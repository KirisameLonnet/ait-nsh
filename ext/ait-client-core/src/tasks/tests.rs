use std::cell::Cell;
use std::rc::Rc;

use tokio::task::LocalSet;

use super::{drive, running, spawn};
use crate::testkit::harness::until;

#[tokio::test(start_paused = true)]
async fn tasks_run_inside_the_driver_and_go_with_it() {
    LocalSet::new()
        .run_until(async {
            assert!(!running());
            assert!(spawn(Box::pin(async {})).is_err(), "nothing drives yet");

            let driver = drive();
            assert!(running());
            let ran = Rc::new(Cell::new(false));
            let flag = ran.clone();
            assert!(spawn(Box::pin(async move { flag.set(true) })).is_ok());
            let driver = tokio::task::spawn_local(driver);
            until("the task ran", || ran.get()).await;

            driver.abort();
            until("the driver is gone", || !running()).await;

            // What is spawned while the app closes is dropped, not handed back to panic with.
            let held = Rc::new(());
            let kept = held.clone();
            assert!(spawn(Box::pin(async move { drop(kept) })).is_ok());
            assert_eq!(Rc::strong_count(&held), 1);
        })
        .await;
}
