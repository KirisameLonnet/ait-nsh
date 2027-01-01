//! Listeners, and a signal for tasks that wait for a change.

use std::cell::{Cell, RefCell};
use std::future::poll_fn;
use std::rc::Rc;
use std::task::{Poll, Waker};

use nsh_core::prelude::{Callback, Stop};

type Listener<T> = Rc<dyn Fn(T)>;

struct Entries<T> {
    next_id: u64,
    items: Vec<(u64, Listener<T>)>,
}

/// The listeners of one kind of change, called in the order they came.
pub(crate) struct Listeners<T>(Rc<RefCell<Entries<T>>>);

impl<T> Clone for Listeners<T> {
    fn clone(&self) -> Self {
        Self(Rc::clone(&self.0))
    }
}

impl<T> Default for Listeners<T> {
    fn default() -> Self {
        Self(Rc::new(RefCell::new(Entries {
            next_id: 0,
            items: Vec::new(),
        })))
    }
}

impl<T: Clone + 'static> Listeners<T> {
    /// Adds a listener; the returned function removes it.
    pub(crate) fn add(&self, listener: Listener<T>) -> impl FnOnce() + use<T> {
        let id = {
            let mut entries = self.0.borrow_mut();
            let id = entries.next_id;
            entries.next_id += 1;
            entries.items.push((id, listener));
            id
        };
        let entries = Rc::downgrade(&self.0);
        move || {
            if let Some(entries) = entries.upgrade() {
                entries.borrow_mut().items.retain(|(other, _)| *other != id);
            }
        }
    }

    /// Calls every listener. They may add and remove listeners meanwhile.
    pub(crate) fn emit(&self, value: &T) {
        let items: Vec<_> = self
            .0
            .borrow()
            .items
            .iter()
            .map(|(_, listener)| listener.clone())
            .collect();
        for listener in items {
            listener(value.clone());
        }
    }

    /// Removes every listener.
    pub(crate) fn clear(&self) {
        self.0.borrow_mut().items.clear();
    }

    /// Whether nobody listens.
    pub(crate) fn is_empty(&self) -> bool {
        self.0.borrow().items.is_empty()
    }
}

impl<T> Listeners<T>
where
    T: Clone + 'static,
    Callback<T>: Post<T>,
{
    /// Adds a TSX listener.
    pub(crate) fn add_callback(&self, callback: Callback<T>) -> Stop {
        Stop::new(self.add(Rc::new(move |value| callback.post_value(value))))
    }
}

/// Posting to a TSX callback, whatever its argument is.
pub(crate) trait Post<T> {
    /// Calls it in the next turn of JS.
    fn post_value(&self, value: T);
}

macro_rules! impl_post {
    ($($value:ty),* $(,)?) => {$(
        impl Post<$value> for Callback<$value> {
            fn post_value(&self, value: $value) {
                self.post(value);
            }
        }
    )*};
}

impl_post!(
    Vec<crate::HostView>,
    crate::HostView,
    crate::TreePatch,
    crate::AttentionNotice,
    crate::SubscriptionEvent,
    nsh_core::JsonValue,
);

/// Tells waiting tasks that something changed.
#[derive(Default)]
pub(crate) struct Changes {
    version: Cell<u64>,
    wakers: RefCell<Vec<Waker>>,
}

impl Changes {
    /// The number of changes so far; [`Self::after`] takes it.
    pub(crate) fn version(&self) -> u64 {
        self.version.get()
    }

    /// Records a change and wakes who waits for one.
    pub(crate) fn notify(&self) {
        self.version.set(self.version.get() + 1);
        for waker in self.wakers.take() {
            waker.wake();
        }
    }

    /// Waits until there is a change `version` does not know.
    pub(crate) async fn after(&self, version: u64) {
        poll_fn(|cx| {
            if self.version.get() != version {
                return Poll::Ready(());
            }
            let mut wakers = self.wakers.borrow_mut();
            if !wakers.iter().any(|waker| waker.will_wake(cx.waker())) {
                wakers.push(cx.waker().clone());
            }
            Poll::Pending
        })
        .await;
    }
}

#[cfg(test)]
mod tests;
