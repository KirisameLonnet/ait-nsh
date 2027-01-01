use nsh_core::{JsonValue, prelude::JsError};

use super::{INVALID_INPUT, permanent, to_js};

#[test]
fn a_thrown_error_has_the_code_and_whether_to_retry() {
    let JsError::Fields(fields) = to_js(permanent(INVALID_INPUT, "no port")) else {
        panic!("an error with properties");
    };

    assert_eq!(fields.message, "no port");
    assert_eq!(fields.field("code"), Some(&JsonValue::from(INVALID_INPUT)));
    assert_eq!(fields.field("retryable"), Some(&JsonValue::from(false)));
}
