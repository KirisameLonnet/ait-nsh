//! Secure storage for host tokens, account credentials, and the P-256 [`DeviceKey`].
//!
//! Native targets use `keyring-core` backed by the OS credential store (Apple Keychain / Protected
//! Keychain, Windows Credential Manager, Linux Secret Service via zbus, Android Keystore). When
//! the OS credential store is unavailable (e.g. headless CI or restricted container), secrets are
//! kept in memory only and NEVER written to plaintext files.

use std::collections::BTreeMap;
#[cfg(not(target_arch = "wasm32"))]
use std::ffi::OsStr;
#[cfg(not(target_arch = "wasm32"))]
use std::path::Path;
use std::sync::{Arc, Mutex};

use ait_wire::device_proof::{DeviceKey, PRIVATE_KEY_BYTES};

use crate::CoreError;

/// Default service identifier used in OS keyrings when no distinct app ID is present.
pub(crate) const KEYRING_SERVICE: &str = "dev.ait.client";
/// Keyring account name for the device's P-256 private key.
pub(crate) const DEVICE_KEY_ACCOUNT: &str = "device-p256-key-v1";

/// Resolves the OS keyring service name from the NSH app identity or data directory.
///
/// Falls back to [`KEYRING_SERVICE`] (`"dev.ait.client"`) when no distinct app ID is present so
/// official builds keep their existing keychain entries unchanged.
#[cfg(not(target_arch = "wasm32"))]
#[must_use]
pub(crate) fn keyring_service_for(app_id: Option<&str>, data_dir: Option<&Path>) -> String {
    if let Some(id) = app_id.map(str::trim).filter(|id| !id.is_empty()) {
        return id.to_owned();
    }
    if let Some(name) = data_dir
        .and_then(Path::file_name)
        .and_then(OsStr::to_str)
        .map(str::trim)
        .filter(|name| !name.is_empty() && *name != "default")
    {
        return name.to_owned();
    }
    KEYRING_SERVICE.to_owned()
}

/// Returns the OS keyring service name for the active NSH app.
///
/// Reads the app identity from `nsh_core` (matching the app ID that backs KV storage's data
/// directory) and falls back to [`KEYRING_SERVICE`] outside an NSH app context.
#[cfg(not(target_arch = "wasm32"))]
#[must_use]
pub(crate) fn current_keyring_service() -> String {
    let app_id = if nsh_core::prelude::try_os().is_some() {
        nsh_core::prelude::app_info().and_then(|info| info.id)
    } else {
        None
    };
    let data_dir = nsh_core::data_dir();
    keyring_service_for(app_id.as_deref(), data_dir.as_deref())
}

/// Abstraction over secret storage backends (OS keyring, Web IndexedDB/memory, test mock).
pub(crate) trait SecretBackend: Send + Sync {
    /// Whether secrets stored here survive process restarts.
    fn is_persistent(&self) -> bool;
    /// Reads secret bytes for `account`, returning `Ok(None)` when absent.
    fn get_secret(&self, account: &str) -> Result<Option<Vec<u8>>, CoreError>;
    /// Stores secret bytes for `account`.
    fn set_secret(&self, account: &str, secret: &[u8]) -> Result<(), CoreError>;
    /// Deletes secret bytes for `account` (no-op if absent).
    fn delete_secret(&self, account: &str) -> Result<(), CoreError>;
}

/// Ephemeral in-memory secret backend (used in tests and as a safe non-plaintext fallback).
#[derive(Debug, Default)]
pub(crate) struct MemorySecretBackend {
    persistent: bool,
    entries: Mutex<BTreeMap<String, Vec<u8>>>,
}

impl MemorySecretBackend {
    /// Creates an in-memory backend; `persistent` controls whether callers treat keys as verified.
    #[must_use]
    pub(crate) fn new(persistent: bool) -> Arc<Self> {
        Arc::new(Self {
            persistent,
            entries: Mutex::new(BTreeMap::new()),
        })
    }
}

impl SecretBackend for MemorySecretBackend {
    fn is_persistent(&self) -> bool {
        self.persistent
    }

    fn get_secret(&self, account: &str) -> Result<Option<Vec<u8>>, CoreError> {
        let guard = self
            .entries
            .lock()
            .map_err(|_| CoreError::secret_store_unavailable("Secret store lock poisoned."))?;
        Ok(guard.get(account).cloned())
    }

    fn set_secret(&self, account: &str, secret: &[u8]) -> Result<(), CoreError> {
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| CoreError::secret_store_unavailable("Secret store lock poisoned."))?;
        guard.insert(account.to_owned(), secret.to_vec());
        Ok(())
    }

    fn delete_secret(&self, account: &str) -> Result<(), CoreError> {
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| CoreError::secret_store_unavailable("Secret store lock poisoned."))?;
        guard.remove(account);
        Ok(())
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod native_keyring {
    use std::sync::Arc;

    use keyring_core::{CredentialStore, Entry, Error as KeyringError};

    use super::{MemorySecretBackend, SecretBackend};
    use crate::CoreError;

    /// OS keyring backend powered by `keyring-core` with safe in-memory fallback when the host OS
    /// credential service is unavailable.
    pub(crate) struct OsKeyringBackend {
        service: String,
        store: Option<Arc<CredentialStore>>,
        memory_fallback: Arc<MemorySecretBackend>,
    }

    impl OsKeyringBackend {
        /// Attempts to initialize the platform's native credential store for `service`.
        #[must_use]
        pub(crate) fn open(service: String) -> Arc<Self> {
            Self::with_store(service, open_platform_store())
        }

        /// Creates a backend bound to `service` over an explicit credential store (used in tests).
        #[must_use]
        pub(crate) fn with_store(
            service: String,
            store: Option<Arc<CredentialStore>>,
        ) -> Arc<Self> {
            Arc::new(Self {
                service,
                store,
                memory_fallback: MemorySecretBackend::new(false),
            })
        }

        fn entry(&self, account: &str) -> Option<Result<Entry, KeyringError>> {
            self.store
                .as_ref()
                .map(|store| Entry::new_in_store(store, &self.service, account))
        }
    }

    impl SecretBackend for OsKeyringBackend {
        fn is_persistent(&self) -> bool {
            self.store.is_some()
        }

        fn get_secret(&self, account: &str) -> Result<Option<Vec<u8>>, CoreError> {
            if let Some(entry_res) = self.entry(account) {
                match entry_res.and_then(|e| e.get_secret()) {
                    Ok(bytes) => return Ok(Some(bytes)),
                    Err(KeyringError::NoEntry) => return Ok(None),
                    // A locked or failing key store is not an absent secret: callers must not replace
                    // what it still holds.
                    Err(_) => {
                        return self
                            .memory_fallback
                            .get_secret(account)?
                            .map(Some)
                            .ok_or_else(|| {
                                CoreError::secret_store_unavailable(
                                    "OS credential store could not be read.",
                                )
                            });
                    }
                }
            }
            self.memory_fallback.get_secret(account)
        }

        fn set_secret(&self, account: &str, secret: &[u8]) -> Result<(), CoreError> {
            if let Some(entry_res) = self.entry(account) {
                if entry_res.and_then(|e| e.set_secret(secret)).is_ok() {
                    let _ = self.memory_fallback.set_secret(account, secret);
                    return Ok(());
                }
                let _ = self.memory_fallback.set_secret(account, secret);
                return Err(CoreError::secret_store_unavailable(
                    "OS credential store rejected secret write; kept in memory only.",
                ));
            }
            let _ = self.memory_fallback.set_secret(account, secret);
            Err(CoreError::secret_store_unavailable(
                "OS credential store is unavailable; kept in memory only.",
            ))
        }

        fn delete_secret(&self, account: &str) -> Result<(), CoreError> {
            let _ = self.memory_fallback.delete_secret(account);
            if let Some(entry_res) = self.entry(account) {
                match entry_res.and_then(|e| e.delete_credential()) {
                    Ok(()) | Err(KeyringError::NoEntry) => {}
                    Err(_) => {
                        return Err(CoreError::secret_store_unavailable(
                            "OS credential store could not delete secret.",
                        ));
                    }
                }
            }
            Ok(())
        }
    }

    fn open_platform_store() -> Option<Arc<CredentialStore>> {
        #[cfg(target_os = "macos")]
        {
            apple_native_keyring_store::keychain::Store::new()
                .ok()
                .map(|s| s as Arc<CredentialStore>)
        }
        #[cfg(target_os = "ios")]
        {
            apple_native_keyring_store::protected::Store::new()
                .ok()
                .map(|s| s as Arc<CredentialStore>)
        }
        #[cfg(target_os = "linux")]
        {
            zbus_secret_service_keyring_store::Store::new()
                .ok()
                .map(|s| s as Arc<CredentialStore>)
        }
        #[cfg(target_os = "windows")]
        {
            windows_native_keyring_store::Store::new()
                .ok()
                .map(|s| s as Arc<CredentialStore>)
        }
        #[cfg(target_os = "android")]
        {
            android_native_keyring_store::Store::new()
                .ok()
                .map(|s| s as Arc<CredentialStore>)
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "ios",
            target_os = "linux",
            target_os = "windows",
            target_os = "android"
        )))]
        {
            None
        }
    }
}

/// High-level secret store managing host tokens, account tokens, and the P-256 [`DeviceKey`].
#[derive(Clone)]
pub(crate) struct SecretStore {
    backend: Arc<dyn SecretBackend>,
}

impl SecretStore {
    /// Creates a secret store using an explicit backend.
    #[must_use]
    pub(crate) fn new(backend: Arc<dyn SecretBackend>) -> Self {
        Self { backend }
    }

    /// Creates the default platform secret store (native OS keyring or wasm in-memory/WebCrypto).
    #[must_use]
    pub(crate) fn platform() -> Self {
        #[cfg(not(target_arch = "wasm32"))]
        {
            // Never touch the host desktop keyring during automated tests.
            if cfg!(test) {
                return Self::memory(true);
            }
            Self::new(native_keyring::OsKeyringBackend::open(
                current_keyring_service(),
            ))
        }
        #[cfg(target_arch = "wasm32")]
        {
            Self::new(MemorySecretBackend::new(false))
        }
    }

    /// Creates an in-memory secret store (for tests).
    #[must_use]
    pub(crate) fn memory(persistent: bool) -> Self {
        Self::new(MemorySecretBackend::new(persistent))
    }

    /// Whether the underlying credential store persists across restarts.
    #[must_use]
    pub(crate) fn is_persistent(&self) -> bool {
        self.backend.is_persistent()
    }

    /// Loads a UTF-8 string secret (host token or account bearer token).
    pub(crate) fn get_string(&self, account: &str) -> Result<Option<String>, CoreError> {
        let Some(bytes) = self.backend.get_secret(account)? else {
            return Ok(None);
        };
        String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| CoreError::secret_store_unavailable("Stored secret is not valid UTF-8."))
    }

    /// Persists a UTF-8 string secret.
    pub(crate) fn set_string(&self, account: &str, value: &str) -> Result<(), CoreError> {
        self.backend.set_secret(account, value.as_bytes())
    }

    /// Removes a secret.
    pub(crate) fn delete(&self, account: &str) -> Result<(), CoreError> {
        self.backend.delete_secret(account)
    }

    /// Loads the persisted P-256 [`DeviceKey`], or generates and stores a new one.
    ///
    /// Returns `(device_key, persisted)` where `persisted` is `true` only if the key is durably
    /// stored in the platform key store. A store that cannot be read is left as it is.
    pub(crate) fn load_or_create_device_key(&self) -> (DeviceKey, bool) {
        let stored = self.backend.get_secret(DEVICE_KEY_ACCOUNT);
        if stored.is_err() {
            // The kept key may still be there: this run uses another, without overwriting it.
            return (DeviceKey::generate(), false);
        }
        if let Ok(Some(bytes)) = stored
            && let Ok(raw) = <[u8; PRIVATE_KEY_BYTES]>::try_from(bytes.as_slice())
            && let Ok(key) = DeviceKey::from_secret_bytes(&raw)
        {
            return (key, self.backend.is_persistent());
        }
        let generated = DeviceKey::generate();
        let secret = generated.to_secret_bytes();
        let persisted = self.backend.set_secret(DEVICE_KEY_ACCOUNT, &secret).is_ok()
            && self.backend.is_persistent();
        (generated, persisted)
    }

    /// Replaces the device key with a newly generated one (used on device key mismatch recovery).
    pub(crate) fn rotate_device_key(&self) -> (DeviceKey, bool) {
        let generated = DeviceKey::generate();
        let secret = generated.to_secret_bytes();
        let persisted = self.backend.set_secret(DEVICE_KEY_ACCOUNT, &secret).is_ok()
            && self.backend.is_persistent();
        (generated, persisted)
    }
}

#[cfg(test)]
mod tests;
