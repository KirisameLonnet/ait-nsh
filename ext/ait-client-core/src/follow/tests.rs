use super::*;

fn sample(offset: f64, content: f64, cause: ScrollCause) -> ScrollSample {
    ScrollSample {
        offset,
        viewport: 100.0,
        content,
        cause: Some(cause),
    }
}

#[test]
fn the_user_detaches_after_24_points_and_returns_at_the_end() {
    let mut follow = FollowController::new(None);
    follow.scrolled(sample(900.0, 1000.0, ScrollCause::User));
    let view = follow.scrolled(sample(890.0, 1000.0, ScrollCause::User));
    assert!(view.following, "10 points are not leaving");
    let view = follow.scrolled(sample(875.0, 1000.0, ScrollCause::User));
    assert!(!view.following && !view.show_jump, "25 in all, still near");
    let view = follow.scrolled(sample(500.0, 1000.0, ScrollCause::User));
    assert!(view.show_jump);
    let view = follow.scrolled(sample(860.0, 1000.0, ScrollCause::User));
    assert!(!view.following, "a pointer must reach the end");
    let view = follow.scrolled(sample(899.5, 1000.0, ScrollCause::User));
    assert!(view.following && !view.show_jump);
}

#[test]
fn moves_up_add_up_across_the_scrolls_that_take_them_back() {
    let mut follow = FollowController::new(None);
    follow.scrolled(sample(900.0, 1000.0, ScrollCause::User));
    follow.scrolled(sample(885.0, 1000.0, ScrollCause::User));
    let view = follow.scrolled(sample(885.0, 1020.0, ScrollCause::Layout));
    assert!(view.scroll.is_some(), "a reply that grew is still followed");
    follow.scrolled(sample(920.0, 1020.0, ScrollCause::User));
    let view = follow.scrolled(sample(905.0, 1020.0, ScrollCause::User));
    assert!(!view.following);
}

#[test]
fn samples_without_a_cause_are_told_apart_by_what_changed() {
    let infer = |offset, content| ScrollSample {
        offset,
        viewport: 100.0,
        content,
        cause: None,
    };
    let mut follow = FollowController::new(None);
    follow.scrolled(infer(900.0, 1000.0));
    // Content grows at the end, or a row above is measured again: the list follows.
    let view = follow.scrolled(infer(900.0, 1300.0));
    assert!(view.following && view.scroll.is_some());
    follow.scrolled(infer(1200.0, 1300.0));
    // A shrink that pulls the offset up is no move of the user.
    assert!(follow.scrolled(infer(1100.0, 1200.0)).following);
    // Rows measured smaller while the user scrolls up are no reason to take them back.
    let mut measured = FollowController::new(None);
    measured.scrolled(infer(900.0, 1000.0));
    assert!(!measured.scrolled(infer(500.0, 950.0)).following);
    // A move up while a reply grows is the user's.
    let view = follow.scrolled(infer(700.0, 1250.0));
    assert!(!view.following && view.show_jump);
    // Older messages put above move the offset with the content.
    assert!(!follow.scrolled(infer(1200.0, 1750.0)).following);
    // Back at the end, while the reply still grows.
    assert!(follow.scrolled(infer(1700.0, 1800.0)).following);
}

#[test]
fn leaving_for_a_search_hit_stops_following() {
    let mut follow = FollowController::new(None);
    follow.scrolled(sample(900.0, 1000.0, ScrollCause::User));
    assert!(!follow.release().following);
    assert!(follow.request(FollowReason::MessageSent).following);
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
    // The first sample of an opening list is not a visit of its start.
    assert!(
        !follow
            .scrolled(sample(0.0, 1000.0, ScrollCause::Layout))
            .wants_older
    );
    follow.scrolled(sample(900.0, 1000.0, ScrollCause::User));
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

#[test]
fn a_change_of_size_is_where_the_next_move_counts_from() {
    let infer = |offset| ScrollSample {
        offset,
        viewport: 100.0,
        content: 1000.0,
        cause: None,
    };
    let mut follow = FollowController::new(None);
    // The list opened at its end without reporting a scroll.
    follow.scrolled(infer(0.0));
    follow.resized(100.0, 1000.0);
    assert!(!follow.scrolled(infer(840.0)).following);
    assert!(!follow.view().show_jump, "60 points from the end are near");
    assert!(follow.resized(100.0, 1020.0).show_jump);
}
