use nsh_core::element::{Point, Points, WheelDelta};

use super::wheel_delta_lines;

#[test]
fn wheel_delta_lines_preserves_scrollback_sign_convention() {
    // Negative y scrolls up into scrollback; positive y scrolls down toward the live bottom.
    assert_eq!(
        wheel_delta_lines(WheelDelta::Lines(Point { x: 0.0, y: -3.0 })),
        -3
    );
    assert_eq!(
        wheel_delta_lines(WheelDelta::Lines(Point { x: 0.0, y: 4.0 })),
        4
    );
    assert_eq!(
        wheel_delta_lines(WheelDelta::Points(Point {
            x: Points(0.0),
            y: Points(-36.0),
        })),
        -2
    );
    assert_eq!(
        wheel_delta_lines(WheelDelta::Points(Point {
            x: Points(0.0),
            y: Points(54.0),
        })),
        3
    );
}
