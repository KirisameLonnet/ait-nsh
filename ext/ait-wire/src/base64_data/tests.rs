use super::*;

type Small = Base64Data<4>;

#[test]
fn bytes_travel_as_base64() {
    let data = Small::new(vec![0, 255, 1]).expect("fits");
    let json = serde_json::to_string(&data).expect("serializes");
    assert_eq!(json, r#""AP8B""#);
    let back: Small = serde_json::from_str(&json).expect("reads");
    assert_eq!(back.as_bytes(), [0, 255, 1]);
    assert_eq!(back.into_bytes(), [0, 255, 1]);
}

#[test]
fn the_limit_holds_both_ways() {
    let error = Small::new(vec![0; 5]).expect_err("too long");
    assert_eq!((error.length, error.limit), (5, 4));
    assert!(serde_json::from_str::<Small>(r#""AAAAAA==""#).is_ok());
    // Five and six bytes have as many characters as four: the decoded length decides.
    assert!(serde_json::from_str::<Small>(r#""AAAAAAA=""#).is_err());
    assert!(serde_json::from_str::<Small>(r#""AAAAAAAAAAAA""#).is_err());
}

#[test]
fn malformed_text_is_refused() {
    for text in [r#""A""#, r#""!!!!""#, "7"] {
        assert!(serde_json::from_str::<Small>(text).is_err(), "{text}");
    }
}
