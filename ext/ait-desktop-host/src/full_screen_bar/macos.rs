//! `AppKit` implementation for matching macOS's full-screen slide-down title bar backdrop to the
//! active window backdrop color when the menu bar auto-hides.

use std::{cell::RefCell, ptr::NonNull};

use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::{
    MainThreadMarker, Message,
    rc::{Retained, Weak},
    runtime::{AnyObject, ProtocolObject},
};
use objc2_app_kit::{
    NSApplication, NSColor, NSView, NSWindow, NSWindowButton,
    NSWindowDidEnterFullScreenNotification, NSWindowStyleMask,
    NSWindowWillExitFullScreenNotification,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSObjectProtocol};

use super::RgbColor;

/// State of one modified `NSTitlebarContainerView`, held weakly so closed windows and rebuilt
/// `AppKit` views are never retained.
struct ModifiedContainer {
    window: Weak<NSWindow>,
    container: Weak<NSView>,
    hidden_views: Vec<Weak<NSView>>,
}

/// Main-thread state for full-screen bar customization.
#[derive(Default)]
struct State {
    color: Option<RgbColor>,
    entries: Vec<ModifiedContainer>,
    observers: Vec<Retained<ProtocolObject<dyn NSObjectProtocol>>>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State::default());
}

/// Updates the target opaque color on the main thread, installing observers once while active and
/// restoring every modified view when `color` is `None`.
pub(super) fn set_color(color: Option<RgbColor>) {
    if let Some(mtm) = MainThreadMarker::new() {
        apply_color_on_main(color, mtm);
    } else {
        DispatchQueue::main().exec_async(move || {
            if let Some(mtm) = MainThreadMarker::new() {
                apply_color_on_main(color, mtm);
            }
        });
    }
}

fn apply_color_on_main(color: Option<RgbColor>, mtm: MainThreadMarker) {
    STATE.with(|cell| {
        let Ok(mut state) = cell.try_borrow_mut() else {
            return;
        };
        state.color = color;
        if color.is_some() {
            ensure_observers(&mut state);
            reconcile_windows(&mut state, mtm);
        } else {
            restore_all(&mut state);
            remove_observers(&mut state);
        }
    });
}

fn ensure_observers(state: &mut State) {
    if !state.observers.is_empty() {
        return;
    }

    let enter_block = RcBlock::new(move |_: NonNull<NSNotification>| {
        if let Some(mtm) = MainThreadMarker::new() {
            reconcile_on_main(mtm);
            // AppKit may finish assembling the full-screen container on the next turn.
            DispatchQueue::main().exec_async(|| {
                if let Some(mtm) = MainThreadMarker::new() {
                    reconcile_on_main(mtm);
                }
            });
        }
    });

    let exit_block = RcBlock::new(move |notification: NonNull<NSNotification>| {
        if MainThreadMarker::new().is_none() {
            return;
        }
        // SAFETY: AppKit invokes the notification block with a live `NSNotification` pointer.
        #[allow(
            unsafe_code,
            reason = "NSNotification block parameter arrives as NonNull"
        )]
        let target = unsafe { notification.as_ref() }.object();
        STATE.with(|cell| {
            let Ok(mut state) = cell.try_borrow_mut() else {
                return;
            };
            restore_for_notification_object(&mut state, target.as_ref());
        });
    });

    let center = NSNotificationCenter::defaultCenter();
    // SAFETY: `NSWindowDidEnterFullScreenNotification` and `NSWindowWillExitFullScreenNotification`
    // are immutable AppKit notification name constants; AppKit delivers window notifications on the
    // main thread, and the returned observer tokens are stored and removed in `remove_observers`.
    #[allow(
        unsafe_code,
        reason = "AppKit notification constants and observer registration are unsafe FFI"
    )]
    unsafe {
        state
            .observers
            .push(center.addObserverForName_object_queue_usingBlock(
                Some(NSWindowDidEnterFullScreenNotification),
                None,
                None,
                &enter_block,
            ));
        state
            .observers
            .push(center.addObserverForName_object_queue_usingBlock(
                Some(NSWindowWillExitFullScreenNotification),
                None,
                None,
                &exit_block,
            ));
    }
}

fn remove_observers(state: &mut State) {
    if state.observers.is_empty() {
        return;
    }
    let center = NSNotificationCenter::defaultCenter();
    for observer in state.observers.drain(..) {
        // SAFETY: `observer` is a token returned by `defaultCenter().addObserverForName...`.
        #[allow(
            unsafe_code,
            reason = "NSNotificationCenter::removeObserver is unsafe FFI"
        )]
        unsafe {
            center.removeObserver(observer.as_ref());
        }
    }
}

fn reconcile_on_main(mtm: MainThreadMarker) {
    STATE.with(|cell| {
        let Ok(mut state) = cell.try_borrow_mut() else {
            return;
        };
        reconcile_windows(&mut state, mtm);
    });
}

fn reconcile_windows(state: &mut State, mtm: MainThreadMarker) {
    let Some(color) = state.color else {
        restore_all(state);
        return;
    };

    prune_stale_entries(state);

    let app = NSApplication::sharedApplication(mtm);
    let windows = app.windows();
    for index in 0..windows.count() {
        let window = windows.objectAtIndex(index);
        if !is_auto_hide_full_screen(&window) {
            continue;
        }
        let Some((bar, container)) = title_bar_views(&window) else {
            continue;
        };
        apply_to_container(state, &window, &bar, &container, color);
    }
}

/// True only when `window` is in full screen and the menu bar auto-hides (`screen_top - window_top
/// < 1.0`). Windows whose menu bar stays above the window are handled by NSH itself and skipped.
fn is_auto_hide_full_screen(window: &NSWindow) -> bool {
    if !window.styleMask().contains(NSWindowStyleMask::FullScreen) {
        return false;
    }
    let Some(screen) = window.screen() else {
        return false;
    };
    let screen_frame = screen.frame();
    let window_frame = window.frame();
    let screen_top = screen_frame.origin.y + screen_frame.size.height;
    let window_top = window_frame.origin.y + window_frame.size.height;
    screen_top - window_top < 1.0
}

fn superview(view: &NSView) -> Option<Retained<NSView>> {
    // SAFETY: Plain main-thread AppKit getter; AppKit keeps the superview alive while `view` is
    // attached to it.
    #[allow(
        unsafe_code,
        reason = "NSView::superview is marked unsafe in objc2-app-kit"
    )]
    unsafe {
        view.superview()
    }
}

/// Locates the traffic-light bar view and its enclosing `NSTitlebarContainerView`.
fn title_bar_views(window: &NSWindow) -> Option<(Retained<NSView>, Retained<NSView>)> {
    let close = window.standardWindowButton(NSWindowButton::CloseButton)?;
    let bar = superview(&close)?;
    let container = superview(&bar)?;
    Some((bar, container))
}

fn apply_to_container(
    state: &mut State,
    window: &Retained<NSWindow>,
    bar: &Retained<NSView>,
    container: &Retained<NSView>,
    color: RgbColor,
) {
    let entry = if let Some(existing) = state.entries.iter_mut().find(|item| {
        item.container
            .load()
            .is_some_and(|c| same_object(&c, container))
    }) {
        existing
    } else {
        state.entries.push(ModifiedContainer {
            window: Weak::from_retained(window),
            container: Weak::from_retained(container),
            hidden_views: Vec::new(),
        });
        let Some(added) = state.entries.last_mut() else {
            return;
        };
        added
    };

    let subviews = container.subviews();
    for index in 0..subviews.count() {
        let view = subviews.objectAtIndex(index);
        if &view == bar || view.isHidden() {
            continue;
        }
        view.setHidden(true);
        let already_tracked = entry.hidden_views.iter().any(|weak| {
            weak.load()
                .is_some_and(|existing| same_object(&existing, &view))
        });
        if !already_tracked {
            entry.hidden_views.push(Weak::from_retained(&view));
        }
    }

    container.setWantsLayer(true);
    if let Some(layer) = container.layer() {
        let fill = NSColor::colorWithSRGBRed_green_blue_alpha(color.r, color.g, color.b, 1.0);
        layer.setBackgroundColor(Some(&fill.CGColor()));
    }
}

fn prune_stale_entries(state: &mut State) {
    let mut kept = Vec::with_capacity(state.entries.len());
    for entry in state.entries.drain(..) {
        let Some(window) = entry.window.load() else {
            continue;
        };
        let Some(container) = entry.container.load() else {
            continue;
        };
        let still_matching = is_auto_hide_full_screen(&window)
            && title_bar_views(&window)
                .is_some_and(|(_, current)| same_object(&current, &container));
        if still_matching {
            kept.push(entry);
        } else {
            restore_entry(&entry);
        }
    }
    state.entries = kept;
}

fn restore_for_notification_object(state: &mut State, target: Option<&Retained<AnyObject>>) {
    let Some(target) = target else {
        restore_all(state);
        return;
    };
    let mut kept = Vec::with_capacity(state.entries.len());
    for entry in state.entries.drain(..) {
        let Some(window) = entry.window.load() else {
            continue;
        };
        if same_object(&window, target) {
            restore_entry(&entry);
        } else {
            kept.push(entry);
        }
    }
    state.entries = kept;
}

fn restore_all(state: &mut State) {
    for entry in state.entries.drain(..) {
        restore_entry(&entry);
    }
}

fn restore_entry(entry: &ModifiedContainer) {
    for weak_view in &entry.hidden_views {
        if let Some(view) = weak_view.load() {
            view.setHidden(false);
        }
    }
    if let Some(container) = entry.container.load()
        && let Some(layer) = container.layer()
    {
        layer.setBackgroundColor(None);
    }
}

fn same_object<A: Message, B: Message>(left: &Retained<A>, right: &Retained<B>) -> bool {
    std::ptr::eq(
        Retained::as_ptr(left).cast::<AnyObject>(),
        Retained::as_ptr(right).cast::<AnyObject>(),
    )
}
