//! The core's own task pool.
//!
//! NSH ends a spawned task with the owner that was current when it started, and a synchronous
//! class member runs outside the reactive graph, where nothing can be spawned at all. Connections
//! outlive both, so `Core.start` hands NSH one task, [`drive`], and everything else runs inside it.

use std::cell::RefCell;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll, Wake, Waker};

use crate::bridge::LocalFuture;

/// The waker of the driver, shared with every task it polls.
type DriverWaker = Arc<Mutex<Option<Waker>>>;

struct TaskWaker {
    ready: AtomicBool,
    driver: DriverWaker,
}

impl Wake for TaskWaker {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.ready.store(true, Ordering::Release);
        wake_driver(&self.driver);
    }
}

fn wake_driver(driver: &DriverWaker) {
    let waker = driver.lock().unwrap_or_else(PoisonError::into_inner).take();
    if let Some(waker) = waker {
        waker.wake();
    }
}

#[derive(Default)]
struct Pool {
    /// The running driver; `None` while no driver polls the pool.
    driver: Option<DriverWaker>,
    /// A driver ran and is gone: the app is closing.
    closed: bool,
    incoming: Vec<LocalFuture<'static, ()>>,
}

thread_local! {
    static POOL: RefCell<Pool> = RefCell::default();
}

/// Queues `future` on the pool, or gives it back when no driver ever ran. After the driver is
/// gone the future is dropped, as the ones it ran were.
pub(crate) fn spawn(future: LocalFuture<'static, ()>) -> Result<(), LocalFuture<'static, ()>> {
    let driver = POOL.with(|pool| {
        let mut pool = pool.borrow_mut();
        let Some(driver) = pool.driver.clone() else {
            return Err((future, pool.closed));
        };
        pool.incoming.push(future);
        Ok(driver)
    });
    match driver {
        Ok(driver) => wake_driver(&driver),
        // Outside the borrow: a future's drop may spawn.
        Err((future, true)) => drop(future),
        Err((future, false)) => return Err(future),
    }
    Ok(())
}

struct Task {
    future: LocalFuture<'static, ()>,
    state: Arc<TaskWaker>,
    waker: Waker,
}

/// Whether a driver polls the pool.
pub(crate) fn running() -> bool {
    POOL.with(|pool| pool.borrow().driver.is_some())
}

/// Polls the pool's tasks; dropping it drops them.
pub(crate) struct Driver {
    waker: DriverWaker,
    tasks: Vec<Task>,
}

/// Takes the pool over. A driver that ran before (hot reload) stops getting new tasks.
pub(crate) fn drive() -> Driver {
    let waker = DriverWaker::default();
    POOL.with(|pool| {
        let mut pool = pool.borrow_mut();
        pool.driver = Some(waker.clone());
        pool.closed = false;
    });
    Driver {
        waker,
        tasks: Vec::new(),
    }
}

impl Driver {
    fn is_current(&self, pool: &Pool) -> bool {
        pool.driver
            .as_ref()
            .is_some_and(|driver| Arc::ptr_eq(driver, &self.waker))
    }

    fn accept(&mut self) {
        let incoming = POOL.with(|pool| {
            let mut pool = pool.borrow_mut();
            if self.is_current(&pool) {
                std::mem::take(&mut pool.incoming)
            } else {
                Vec::new()
            }
        });
        self.tasks.extend(incoming.into_iter().map(|future| {
            let state = Arc::new(TaskWaker {
                ready: AtomicBool::new(true),
                driver: self.waker.clone(),
            });
            Task {
                future,
                waker: Waker::from(state.clone()),
                state,
            }
        }));
    }
}

impl Future for Driver {
    type Output = ();

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        // Set before the tasks run: a wake during the pass schedules another pass.
        *self.waker.lock().unwrap_or_else(PoisonError::into_inner) = Some(cx.waker().clone());
        self.accept();
        self.tasks.retain_mut(|task| {
            !task.state.ready.swap(false, Ordering::AcqRel)
                || task
                    .future
                    .as_mut()
                    .poll(&mut Context::from_waker(&task.waker))
                    .is_pending()
        });
        Poll::Pending
    }
}

impl Drop for Driver {
    fn drop(&mut self) {
        let abandoned = POOL.with(|pool| {
            let mut pool = pool.borrow_mut();
            if self.is_current(&pool) {
                pool.driver = None;
                pool.closed = true;
                std::mem::take(&mut pool.incoming)
            } else {
                Vec::new()
            }
        });
        // Outside the borrow: a task's drop may spawn.
        drop(abandoned);
    }
}

#[cfg(test)]
mod tests;
