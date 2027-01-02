use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

#[cfg(not(target_arch = "wasm32"))]
use keyring_core::CredentialStore;
use nsh_core::element::{AppDirs, EngineContext};

#[cfg(not(target_arch = "wasm32"))]
use super::native_keyring::OsKeyringBackend;
use super::{
    KEYRING_SERVICE, SecretBackend, SecretStore, current_keyring_service, keyring_service_for,
};
use crate::CoreError;

/// A locked key store: it reads nothing, and counts what would overwrite it.
#[derive(Default)]
struct Locked {
    writes: AtomicUsize,
}

impl SecretBackend for Locked {
    fn is_persistent(&self) -> bool {
        true
    }

    fn get_secret(&self, _: &str) -> Result<Option<Vec<u8>>, CoreError> {
        Err(CoreError::secret_store_unavailable("locked"))
    }

    fn set_secret(&self, _: &str, _: &[u8]) -> Result<(), CoreError> {
        self.writes.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    fn delete_secret(&self, _: &str) -> Result<(), CoreError> {
        Ok(())
    }
}

#[test]
fn a_store_that_cannot_be_read_keeps_its_device_key() {
    let backend = Arc::new(Locked::default());
    let (_, kept) = SecretStore::new(backend.clone()).load_or_create_device_key();
    assert!(!kept);
    assert_eq!(backend.writes.load(Ordering::Relaxed), 0);
}

#[test]
fn strings_come_back_until_deleted() {
    let store = SecretStore::memory(true);
    store.set_string("a", "value").expect("stored");
    assert_eq!(
        store.get_string("a").expect("read").as_deref(),
        Some("value")
    );
    store.delete("a").expect("deleted");
    assert_eq!(store.get_string("a").expect("read"), None);
}

#[test]
fn the_device_key_is_kept_only_where_the_store_persists() {
    for persistent in [true, false] {
        let store = SecretStore::memory(persistent);
        let (first, kept) = store.load_or_create_device_key();
        let (again, _) = store.load_or_create_device_key();
        assert_eq!(kept, persistent);
        assert_eq!(first.to_secret_bytes(), again.to_secret_bytes());
        let (rotated, _) = store.rotate_device_key();
        assert_ne!(rotated.to_secret_bytes(), first.to_secret_bytes());
    }
}

#[test]
fn keyring_service_defaults_to_official_app_id() {
    assert_eq!(keyring_service_for(None, None), KEYRING_SERVICE);
    assert_eq!(keyring_service_for(None, None), "dev.ait.client");
    assert_eq!(
        keyring_service_for(Some("dev.ait.client"), None),
        "dev.ait.client"
    );
    assert_eq!(
        keyring_service_for(
            None,
            Some(Path::new("/Users/u/Library/Application Support/default"))
        ),
        "dev.ait.client"
    );
    assert_eq!(
        keyring_service_for(
            None,
            Some(Path::new(
                "/Users/u/Library/Application Support/dev.ait.client"
            ))
        ),
        "dev.ait.client"
    );
}

#[test]
fn keyring_service_follows_distinct_app_ids() {
    assert_eq!(
        keyring_service_for(Some("dev.ait.client.qa"), None),
        "dev.ait.client.qa"
    );
    assert_eq!(
        keyring_service_for(
            None,
            Some(Path::new(
                "/Users/u/Library/Application Support/dev.ait.client.qa"
            ))
        ),
        "dev.ait.client.qa"
    );
    assert_eq!(
        keyring_service_for(
            Some("dev.ait.client.beta"),
            Some(Path::new(
                "/Users/u/Library/Application Support/dev.ait.client.qa"
            ))
        ),
        "dev.ait.client.beta"
    );
}

#[test]
fn current_keyring_service_reads_nsh_core_app_dirs() {
    assert_eq!(current_keyring_service(), "dev.ait.client");

    let mut default_dirs = AppDirs::default();
    default_dirs.data_dir = Some(PathBuf::from(
        "/Users/u/Library/Application Support/dev.ait.client",
    ));
    let default_ctx = EngineContext::default().with(default_dirs);
    {
        let _guard = default_ctx.enter();
        assert_eq!(current_keyring_service(), "dev.ait.client");
    }

    let mut qa_dirs = AppDirs::default();
    qa_dirs.data_dir = Some(PathBuf::from(
        "/Users/u/Library/Application Support/dev.ait.client.qa",
    ));
    let qa_ctx = EngineContext::default().with(qa_dirs);
    {
        let _guard = qa_ctx.enter();
        assert_eq!(current_keyring_service(), "dev.ait.client.qa");
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn os_keyring_backend_isolates_entries_by_service_name() {
    let mock: Arc<CredentialStore> = keyring_core::mock::Store::new().expect("mock store");
    let official = SecretStore::new(OsKeyringBackend::with_store(
        "dev.ait.client".to_owned(),
        Some(mock.clone()),
    ));
    let qa = SecretStore::new(OsKeyringBackend::with_store(
        "dev.ait.client.qa".to_owned(),
        Some(mock),
    ));

    official
        .set_string("account-session-v1", "official-session")
        .expect("official write");
    qa.set_string("account-session-v1", "qa-session")
        .expect("qa write");

    assert_eq!(
        official
            .get_string("account-session-v1")
            .expect("official read")
            .as_deref(),
        Some("official-session")
    );
    assert_eq!(
        qa.get_string("account-session-v1")
            .expect("qa read")
            .as_deref(),
        Some("qa-session")
    );

    qa.delete("account-session-v1").expect("qa delete");
    assert_eq!(
        qa.get_string("account-session-v1").expect("qa read after"),
        None
    );
    assert_eq!(
        official
            .get_string("account-session-v1")
            .expect("official preserved")
            .as_deref(),
        Some("official-session")
    );
}
