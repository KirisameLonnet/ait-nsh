use super::*;

fn sample(offset: f64, content: f64, cause: ScrollCause) -> ScrollSample {
    ScrollSample {
        offset,
        viewport: 100.0,
        content,
        cause,
    }
}

#[test]
fn the_user_detaches_by_scrolling_up_and_returns_at_the_end() {
    let mut follow = FollowController::new(None);
    follow.scrolled(sample(900.0, 1000.0, ScrollCause::User));
    let view = follow.scrolled(sample(890.0, 1000.0, ScrollCause::User));
    assert!(!view.following && !view.show_jump, "still near the end");
    let view = follow.scrolled(sample(500.0, 1000.0, ScrollCause::User));
    assert!(view.show_jump);
    let view = follow.scrolled(sample(860.0, 1000.0, ScrollCause::User));
    assert!(!view.following, "a pointer must reach the end");
    let view = follow.scrolled(sample(900.0, 1000.0, ScrollCause::User));
    assert!(view.following);
}

#[test]
fn layout_keeps_the_end_only_while_following() {
    let mut follow = FollowController::new(None);
    follow.scrolled(sample(900.0, 1000.0, ScrollCause::User));
    let view = follow.scrolled(sample(900.0, 1500.0, ScrollCause::Layout));
    assert_eq!(view.scroll.map(|scroll| scroll.animated), Some(false));
    follow.scrolled(sample(200.0, 1500.0, ScrollCause::User));
    let view = follow.scrolled(sample(200.0, 2000.0, ScrollCause::Layout));
    assert!(view.scroll.is_none() && !view.following);
}

#[test]
fn only_a_jump_is_animated() {
    let mut follow = FollowController::new(None);
    for reason in [
        FollowReason::InitialEntry,
        FollowReason::Resume,
        FollowReason::MessageSent,
        FollowReason::Rewind,
        FollowReason::JumpToBottom,
    ] {
        let view = follow.request(reason);
        assert_eq!(
            view.scroll.map(|scroll| scroll.animated),
            Some(reason == FollowReason::JumpToBottom)
        );
    }
}

#[test]
fn older_history_is_wanted_once_per_visit_of_the_top() {
    let mut follow = FollowController::new(None);
    follow.set_history(false, true, false);
    assert!(
        follow
            .scrolled(sample(90.0, 1000.0, ScrollCause::User))
            .wants_older
    );
    assert!(
        !follow
            .scrolled(sample(20.0, 1000.0, ScrollCause::User))
            .wants_older
    );
    follow.scrolled(sample(300.0, 1000.0, ScrollCause::User));
    assert!(
        follow
            .scrolled(sample(10.0, 1000.0, ScrollCause::User))
            .wants_older
    );
    assert!(follow.set_history(true, true, false).show_jump);
}
