use serde::Deserialize;

#[derive(Debug, PartialEq, Deserialize)]
struct Message {
    #[serde(default, deserialize_with = "super::optional")]
    seconds: Option<u64>,
    #[serde(default, deserialize_with = "super::list")]
    names: Vec<String>,
}

fn read(text: &str) -> Message {
    serde_json::from_str(text).expect("never refused")
}

#[test]
fn readable_values_are_kept() {
    let message = read(r#"{"seconds":3,"names":["a",1,"b",null]}"#);
    assert_eq!(message.seconds, Some(3));
    assert_eq!(message.names, ["a", "b"]);
}

#[test]
fn other_shapes_count_as_none() {
    let nothing = Message {
        seconds: None,
        names: Vec::new(),
    };
    for text in [
        "{}",
        r#"{"seconds":null,"names":null}"#,
        r#"{"seconds":2.5,"names":{"a":1}}"#,
        r#"{"seconds":-1,"names":"a"}"#,
    ] {
        assert_eq!(read(text), nothing, "{text}");
    }
}
