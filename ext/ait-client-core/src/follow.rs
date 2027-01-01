use nsh_core::prelude::*;

/// Default distance from the bottom edge (in points) that counts as "near the end".
const DEFAULT_NEAR_POINTS: f64 = 64.0;
/// Default upward movement (in points), added up, by which the user leaves the end.
const DEFAULT_DETACH_POINTS: f64 = 24.0;
/// Default distance from the end at which scrolling down follows again.
const DEFAULT_RESUME_POINTS: f64 = 1.0;
/// Rounding of layout positions: closer than this is at the end.
const SLACK_POINTS: f64 = 0.5;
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
    /// What moved it; without it, told apart by what changed since the last sample.
    #[prop(nullable)]
    pub cause: Option<ScrollCause>,
}

/// How the list follows.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
#[prop(exact)]
pub struct FollowOptions {
    /// Points from the end that count as near (64).
    pub near: Option<f64>,
    /// Points the user must move up, added up, to detach (24).
    pub detach: Option<f64>,
    /// Points from the end at which scrolling down follows again (1).
    pub resume: Option<f64>,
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
    resume: f64,
    /// How far the user moved up since last moving down.
    away: f64,
    /// Height of the viewport and of the content in the last sample.
    last_size: (f64, f64),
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
        let points = |value: Option<f64>, fallback: f64| {
            value
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(fallback)
        };
        Self {
            near: points(opts.near, DEFAULT_NEAR_POINTS),
            detach: points(opts.detach, DEFAULT_DETACH_POINTS),
            resume: points(opts.resume, DEFAULT_RESUME_POINTS),
            away: 0.0,
            last_size: (0.0, 0.0),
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
        let at_bottom = self.distance <= SLACK_POINTS;

        let delta = offset - self.last_offset.unwrap_or(offset);
        let cause = sample.cause.unwrap_or_else(|| {
            let (old_viewport, old_content) = self.last_size;
            let grew = content - old_content;
            // Content moves the list up only by shrinking under its end, which leaves it there;
            // rows measured while the user scrolls change the content both ways.
            let user = self.last_offset.is_some()
                && (viewport - old_viewport).abs() <= SLACK_POINTS
                && if delta < 0.0 {
                    grew >= -SLACK_POINTS || !at_bottom
                } else {
                    delta > 0.0 && grew.abs() <= SLACK_POINTS
                };
            if user {
                ScrollCause::User
            } else {
                ScrollCause::Layout
            }
        });

        // Moving down to the end follows again, also while a reply makes the content grow.
        if !self.following
            && !self.has_newer
            && delta > 0.0
            && self.distance <= self.resume
            && cause != ScrollCause::Command
        {
            self.following = true;
            self.away = 0.0;
            self.scroll = None;
        }

        match cause {
            ScrollCause::User if self.following => {
                if delta < 0.0 {
                    self.away -= delta;
                    // A few points up are taken back by the next change of the content.
                    if self.away >= self.detach && !at_bottom {
                        self.following = false;
                        self.scroll = None;
                    }
                } else if self.scroll.is_none() {
                    // A move down that no command of ours made starts the count again.
                    self.away = 0.0;
                }
            }
            ScrollCause::Layout => {
                if self.following && !self.has_newer && !at_bottom {
                    self.issue_scroll(false);
                }
            }
            ScrollCause::User | ScrollCause::Command => {}
        }
        if at_bottom {
            self.scroll = None;
        }

        // A list that follows its end and overflows is not at its start, whatever its first
        // samples say while it opens.
        self.near_top =
            offset <= OLDER_POINTS && (!self.following || content <= viewport + SLACK_POINTS);
        self.asked_older &= self.near_top;

        self.last_offset = Some(offset);
        self.last_size = (viewport, content);
        self.build_view()
    }

    /// Goes to the end and follows again.
    pub fn request(&mut self, reason: FollowReason) -> FollowView {
        self.following = true;
        self.away = 0.0;
        self.issue_scroll(reason == FollowReason::JumpToBottom);
        self.build_view()
    }

    /// The list goes elsewhere on purpose (a search hit, a turn of the outline): stop following.
    pub fn release(&mut self) -> FollowView {
        self.following = false;
        self.scroll = None;
        self.build_view()
    }

    /// The content or the viewport changed height, which no scroll reports. A list that
    /// follows is held at its end by its platform, so the next move counts from there.
    pub fn resized(&mut self, viewport: f64, content: f64) -> FollowView {
        if viewport.is_finite() && content.is_finite() {
            let end = (content - viewport).max(0.0);
            if self.following && !self.has_newer {
                self.last_size = (viewport.max(0.0), content.max(0.0));
                self.last_offset = Some(end);
                self.distance = 0.0;
            } else {
                self.distance = (end - self.last_offset.unwrap_or(end)).max(0.0);
            }
        }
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
