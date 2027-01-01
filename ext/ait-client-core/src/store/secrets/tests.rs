use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::{SecretBackend, SecretStore};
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
