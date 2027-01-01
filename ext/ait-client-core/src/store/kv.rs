//! Non-secret metadata storage backed by NSH `Storage` when available, with an in-memory fallback
//! for headless unit tests.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde::{Serialize, de::DeserializeOwned};

/// Abstract key-value store for non-secret client metadata (saved hosts, preferences, center choice).
pub(crate) trait KvBackend: Send + Sync {
    /// Reads a string value by key.
    fn get(&self, key: &str) -> Option<String>;
    /// Persists a string value by key.
    fn set(&self, key: &str, value: &str);
    /// Removes a key.
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    fn remove(&self, key: &str);
}

/// In-memory key-value backend for tests and headless environments.
#[derive(Debug, Default)]
pub(crate) struct MemoryKv {
    entries: Mutex<BTreeMap<String, String>>,
}

impl MemoryKv {
    /// Creates an empty in-memory store.
    #[must_use]
    #[cfg_attr(
        not(any(test, feature = "testkit")),
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }
}

impl KvBackend for MemoryKv {
    fn get(&self, key: &str) -> Option<String> {
        self.entries
            .lock()
            .ok()
            .and_then(|map| map.get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) {
        if let Ok(mut map) = self.entries.lock() {
            map.insert(key.to_owned(), value.to_owned());
        }
    }

    fn remove(&self, key: &str) {
        if let Ok(mut map) = self.entries.lock() {
            map.remove(key);
        }
    }
}

/// Platform key-value backend that delegates to `nsh_core::storage::Storage` when an NSH engine
/// context is active, and falls back to an in-memory map otherwise.
#[derive(Debug, Default)]
pub(crate) struct PlatformKv {
    fallback: MemoryKv,
}

impl PlatformKv {
    /// Creates a platform key-value backend.
    #[must_use]
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }
}

impl KvBackend for PlatformKv {
    fn get(&self, key: &str) -> Option<String> {
        if nsh_core::prelude::try_os().is_some() {
            nsh_core::storage::Storage::get_item(key)
        } else {
            self.fallback.get(key)
        }
    }

    fn set(&self, key: &str, value: &str) {
        if nsh_core::prelude::try_os().is_some() {
            let _ = nsh_core::storage::Storage::set_item(key, value);
        } else {
            self.fallback.set(key, value);
        }
    }

    fn remove(&self, key: &str) {
        if nsh_core::prelude::try_os().is_some() {
            nsh_core::storage::Storage::remove_item(key);
        } else {
            self.fallback.remove(key);
        }
    }
}

/// Typed JSON helper wrapper around a [`KvBackend`].
#[derive(Clone)]
pub(crate) struct KvStore {
    backend: Arc<dyn KvBackend>,
}

impl KvStore {
    /// Wraps a backend.
    #[must_use]
    pub(crate) fn new(backend: Arc<dyn KvBackend>) -> Self {
        Self { backend }
    }

    /// Creates a store backed by the platform NSH storage with in-memory fallback.
    #[must_use]
    pub(crate) fn platform() -> Self {
        Self::new(PlatformKv::new())
    }

    /// Creates a store backed purely by memory (for tests).
    #[must_use]
    #[cfg_attr(
        not(any(test, feature = "testkit")),
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    pub(crate) fn memory() -> Self {
        Self::new(MemoryKv::new())
    }

    /// Reads and deserializes a JSON entry.
    #[must_use]
    pub(crate) fn get_json<T: DeserializeOwned>(&self, key: &str) -> Option<T> {
        let raw = self.backend.get(key)?;
        serde_json::from_str(&raw).ok()
    }

    /// Serializes and writes a JSON entry.
    pub(crate) fn set_json<T: Serialize>(&self, key: &str, value: &T) {
        if let Ok(raw) = serde_json::to_string(value) {
            self.backend.set(key, &raw);
        }
    }

    /// Deletes a key.
    #[cfg_attr(
        test,
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    pub(crate) fn remove(&self, key: &str) {
        self.backend.remove(key);
    }
}
