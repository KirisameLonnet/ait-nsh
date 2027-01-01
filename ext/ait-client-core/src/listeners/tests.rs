use std::cell::RefCell;
use std::rc::Rc;

use tokio::task::LocalSet;

use super::{Changes, Listeners};

#[test]
fn listeners_hear_in_order_until_removed() {
    let listeners = Listeners::<u32>::default();
    let heard = Rc::new(RefCell::new(Vec::new()));
    let listen = |tag: u32| {
        let heard = heard.clone();
        listeners.add(Rc::new(move |value| heard.borrow_mut().push((tag, value))))
    };
    let first = listen(1);
    let _second = listen(2);
    listeners.emit(&7);
    first();
    listeners.emit(&8);
    assert_eq!(*heard.borrow(), [(1, 7), (2, 7), (2, 8)]);
    listeners.clear();
    assert!(listeners.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_change_wakes_every_waiter_once() {
    LocalSet::new()
        .run_until(async {
            let changes = Rc::new(Changes::default());
            let waiters: Vec<_> = (0..2)
                .map(|_| {
                    let changes = changes.clone();
                    let version = changes.version();
                    tokio::task::spawn_local(async move { changes.after(version).await })
                })
                .collect();
            tokio::task::yield_now().await;
            changes.notify();
            for waiter in waiters {
                assert!(waiter.await.is_ok());
            }
            // A change that came before the wait is seen.
            changes.after(0).await;
        })
        .await;
}
