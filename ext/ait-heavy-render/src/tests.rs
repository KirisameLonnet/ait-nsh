use std::{
    collections::BTreeMap,
    future::Future,
    pin::Pin,
    sync::{Arc, Condvar, Mutex},
    task::{Context, Poll, Wake, Waker},
};

use crate::{
    HeavyRender, Mermaid, MermaidOptions, RenderCapabilities, TerminalEngine,
    view::{REASON_BUILT_WITHOUT_GHOSTTY, REASON_UNSUPPORTED_PLATFORM, resolve_engine},
};

struct ParkWaker {
    ready: Mutex<bool>,
    cv: Condvar,
}

impl Wake for ParkWaker {
    fn wake(self: Arc<Self>) {
        if let Ok(mut ready) = self.ready.lock() {
            *ready = true;
            self.cv.notify_one();
        }
    }

    fn wake_by_ref(self: &Arc<Self>) {
        if let Ok(mut ready) = self.ready.lock() {
            *ready = true;
            self.cv.notify_one();
        }
    }
}

fn block_on<F: Future>(future: F) -> F::Output {
    let park = Arc::new(ParkWaker {
        ready: Mutex::new(false),
        cv: Condvar::new(),
    });
    let waker = Waker::from(Arc::clone(&park));
    let mut cx = Context::from_waker(&waker);
    let mut future = Box::pin(future);
    loop {
        match Pin::as_mut(&mut future).poll(&mut cx) {
            Poll::Ready(out) => return out,
            Poll::Pending => {
                if let Ok(mut ready) = park.ready.lock() {
                    while !*ready {
                        ready = park.cv.wait(ready).expect("condvar wait failed");
                    }
                    *ready = false;
                }
            }
        }
    }
}

#[test]
fn capabilities_reflect_build_features() {
    let caps = HeavyRender::capabilities();
    assert!(caps.mermaid);
    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    {
        assert!(caps.ghostty);
        assert!(caps.gpu_terminal);
    }
    #[cfg(not(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    )))]
    {
        assert!(!caps.ghostty);
        assert!(!caps.gpu_terminal);
    }
}

#[test]
fn engine_resolution_respects_capabilities_and_explicit_text() {
    let with_gpu = RenderCapabilities {
        ghostty: true,
        gpu_terminal: true,
        mermaid: true,
    };
    let without_ghostty = RenderCapabilities {
        ghostty: false,
        gpu_terminal: false,
        mermaid: true,
    };
    let unsupported_platform = RenderCapabilities {
        ghostty: true,
        gpu_terminal: false,
        mermaid: true,
    };

    assert_eq!(
        resolve_engine(TerminalEngine::Auto, &with_gpu),
        (TerminalEngine::Gpu, None)
    );
    assert_eq!(
        resolve_engine(TerminalEngine::Gpu, &with_gpu),
        (TerminalEngine::Gpu, None)
    );
    assert_eq!(
        resolve_engine(TerminalEngine::Text, &with_gpu),
        (TerminalEngine::Text, None)
    );
    assert_eq!(
        resolve_engine(TerminalEngine::Auto, &without_ghostty),
        (TerminalEngine::Text, Some(REASON_BUILT_WITHOUT_GHOSTTY))
    );
    assert_eq!(
        resolve_engine(TerminalEngine::Gpu, &unsupported_platform),
        (TerminalEngine::Text, Some(REASON_UNSUPPORTED_PLATFORM))
    );
}

#[test]
fn mermaid_module_render_entry_point_succeeds() {
    let mut colors = BTreeMap::new();
    colors.insert("background".to_owned(), "#111827".to_owned());
    colors.insert("foreground".to_owned(), "#f9fafb".to_owned());
    colors.insert("primary".to_owned(), "#38bdf8".to_owned());
    let options = MermaidOptions {
        colors,
        font_family: Some("Inter".to_owned()),
    };

    let svg = block_on(Mermaid::render("graph TD\n  A-->B\n".to_owned(), options))
        .expect("mermaid render failed");
    assert!(svg.svg.contains("<svg"));
    assert!(svg.width > 0.0);
    assert!(svg.height > 0.0);
}
