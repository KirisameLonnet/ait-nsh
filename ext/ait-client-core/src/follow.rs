use nsh_core::prelude::*;

/// Default distance from the bottom edge (in points) that counts as "near the end".
const DEFAULT_NEAR_POINTS: f64 = 64.0;
/// Default upward movement (in points) required for a user scroll to detach from following.
const DEFAULT_DETACH_POINTS: f64 = 1.0;
/// How near the top asks for older history.
const OLDER_POINTS: f64 = 96.0;

/// Why the list should go to its end.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum FollowReason {
    /// The timeline was opened.
    InitialEntry,
    /// The app came back to the foreground.
    Resume,
    /// The user pressed "jump to latest".
    JumpToBottom,
    /// The user sent a message.
    MessageSent,
    /// The conversation was taken back.
    Rewind,
}

/// What moved the list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ScrollCause {
    /// A wheel, a finger, a key, the scrollbar.
    User,
    /// The content or the viewport changed size.
    Layout,
    /// A command of the core.
    Command,
}

/// Where the list is, in points.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ScrollSample {
    /// Points above the viewport.
    pub offset: f64,
    /// The height of the viewport.
    pub viewport: f64,
    /// The height of the content.
    pub content: f64,
    /// What moved it.
    pub cause: ScrollCause,
}

/// How the list follows.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
#[prop(exact)]
pub struct FollowOptions {
    /// Points from the end that count as near (64 with a pointer, 32 with touch).
    pub near: Option<f64>,
    /// Points a drag must move up to detach (1 with a pointer, 24 with touch).
    pub detach: Option<f64>,
}

/// What the list shows and does.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FollowView {
    /// New content keeps the list at its end.
    pub following: bool,
    /// Show "jump to latest".
    pub show_jump: bool,
    /// Scroll to the end now; the same serial is one command.
    #[prop(nullable)]
    pub scroll: Option<FollowScroll>,
    /// The start is near: call `loadOlder()`.
    pub wants_older: bool,
}

/// A scroll to the end.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FollowScroll {
    /// Grows with every command.
    pub serial: u32,
    /// Glide there instead of jumping.
    pub animated: bool,
}

/// Decides whether a list follows its end. Pure: no host, no listener.
#[class]
#[expect(
    clippy::struct_excessive_bools,
    reason = "independent flags of the view"
)]
pub struct FollowController {
    near: f64,
    detach: f64,
    following: bool,
    serial: u32,
    scroll: Option<FollowScroll>,
    last_offset: Option<f64>,
    has_newer: bool,
    has_older: bool,
    loading_older: bool,
    near_top: bool,
    /// Older history was already asked for since the top was reached.
    asked_older: bool,
    distance: f64,
}

impl FollowController {
    fn build_view(&mut self) -> FollowView {
        // True once per visit of the top.
        let wants_older =
            self.near_top && self.has_older && !self.loading_older && !self.asked_older;
        self.asked_older |= wants_older;
        FollowView {
            following: self.following,
            show_jump: self.has_newer || !self.following && self.distance > self.near,
            scroll: self.scroll.clone(),
            wants_older,
        }
    }

    fn issue_scroll(&mut self, animated: bool) {
        self.serial = self.serial.saturating_add(1);
        self.scroll = Some(FollowScroll {
            serial: self.serial,
            animated,
        });
    }
}

#[class]
impl FollowController {
    /// Starts following.
    pub fn new(options: Option<FollowOptions>) -> Self {
        let opts = options.unwrap_or_default();
        let near = opts
            .near
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(DEFAULT_NEAR_POINTS);
        let detach = opts
            .detach
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(DEFAULT_DETACH_POINTS);
        Self {
            near,
            detach,
            following: true,
            serial: 0,
            scroll: None,
            last_offset: None,
            has_newer: false,
            has_older: false,
            loading_older: false,
            near_top: false,
            asked_older: false,
            distance: 0.0,
        }
    }

    /// The state now.
    pub fn view(&self) -> FollowView {
        FollowView {
            following: self.following,
            show_jump: self.has_newer || !self.following && self.distance > self.near,
            scroll: self.scroll.clone(),
            wants_older: false,
        }
    }

    /// Takes a scroll or a change of size.
    pub fn scrolled(&mut self, sample: ScrollSample) -> FollowView {
        let offset = if sample.offset.is_finite() {
            sample.offset.max(0.0)
        } else {
            0.0
        };
        let viewport = if sample.viewport.is_finite() {
            sample.viewport.max(0.0)
        } else {
            0.0
        };
        let content = if sample.content.is_finite() {
            sample.content.max(0.0)
        } else {
            0.0
        };

        self.distance = (content - (offset + viewport)).max(0.0);
        let at_bottom = self.distance <= self.near;
        self.near_top = offset <= OLDER_POINTS;
        self.asked_older &= self.near_top;

        match sample.cause {
            ScrollCause::User => {
                let delta = offset - self.last_offset.unwrap_or(offset);
                if self.following {
                    let detaches =
                        -delta >= self.detach || self.last_offset.is_none() && !at_bottom;
                    if detaches {
                        self.following = false;
                        self.scroll = None;
                    } else if at_bottom {
                        self.scroll = None;
                    }
                } else {
                    // A pointer must reach the end; a finger may stop near it.
                    let reach = if self.detach <= DEFAULT_DETACH_POINTS {
                        self.detach
                    } else {
                        self.near
                    };
                    if delta > 0.0 && self.distance <= reach && !self.has_newer {
                        self.following = true;
                        self.scroll = None;
                    }
                }
            }
            ScrollCause::Layout => {
                if self.following && !self.has_newer && !at_bottom {
                    self.issue_scroll(false);
                } else if at_bottom {
                    self.scroll = None;
                }
            }
            ScrollCause::Command => {
                if at_bottom {
                    self.scroll = None;
                }
            }
        }

        self.last_offset = Some(offset);
        self.build_view()
    }

    /// Goes to the end and follows again.
    pub fn request(&mut self, reason: FollowReason) -> FollowView {
        self.following = true;
        self.issue_scroll(reason == FollowReason::JumpToBottom);
        self.build_view()
    }

    /// The timeline's `hasNewer`, `hasOlder` and `loadingOlder`.
    pub fn set_history(
        &mut self,
        has_newer: bool,
        has_older: bool,
        loading_older: bool,
    ) -> FollowView {
        self.has_newer = has_newer;
        self.has_older = has_older;
        self.loading_older = loading_older;
        if has_newer {
            self.following = false;
            self.scroll = None;
        }
        self.build_view()
    }
}

#[cfg(test)]
mod tests;
