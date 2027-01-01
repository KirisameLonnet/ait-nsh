use serde_json::json;

use super::super::voice::CAPTURE_FORMAT;
use super::*;

#[test]
fn a_dictation_is_sent_in_numbered_chunks() {
    let id = || "d".to_owned();
    let format = "audio/pcm;rate=16000;bits=16";
    let start = DictationStart {
        dictation_id: id(),
        format: CAPTURE_FORMAT,
    };
    let chunk = DictationChunk {
        dictation_id: id(),
        seq: 0,
        audio: AudioData::new(vec![1, 2]).expect("fits"),
        format: CAPTURE_FORMAT,
    };
    let finish = DictationFinish {
        dictation_id: id(),
        final_seq: 0,
    };
    let value = |value: serde_json::Result<Value>| value.expect("serializes");
    assert_eq!(
        value(serde_json::to_value(start)),
        json!({"dictationId": "d", "format": format})
    );
    assert_eq!(
        value(serde_json::to_value(chunk)),
        json!({"dictationId": "d", "seq": 0, "audio": "AQI=", "format": format})
    );
    assert_eq!(
        value(serde_json::to_value(finish)),
        json!({"dictationId": "d", "finalSeq": 0})
    );
}

#[test]
fn every_event_is_read() {
    let updates = [
        // Nothing was received yet.
        (json!({"ackSeq": -1}), DictationUpdate::Acknowledged(-1)),
        (
            json!({"timeoutMs": 1500}),
            DictationUpdate::FinishAccepted(Duration::from_millis(1500)),
        ),
        (
            json!({"text": "he"}),
            DictationUpdate::Partial("he".to_owned()),
        ),
        (
            json!({"text": "hello"}),
            DictationUpdate::Final("hello".to_owned()),
        ),
        (
            json!({"error": "Too long", "retryable": false}),
            DictationUpdate::Failed {
                error: "Too long".to_owned(),
                retryable: false,
                reason_code: None,
                missing_model_ids: Vec::new(),
            },
        ),
    ];
    for (method, (mut params, update)) in DictationEvent::METHODS.into_iter().zip(updates) {
        assert!(
            DictationEvent::decode(method, params.clone()).is_err(),
            "no id"
        );
        params["dictationId"] = json!("d");
        let event = DictationEvent::decode(method, params).expect("valid");
        let expected = DictationEvent {
            dictation_id: "d".to_owned(),
            update,
        };
        assert_eq!(event, Some(expected), "{method}");
    }
    assert_eq!(
        DictationEvent::decode("voice.error", json!({})).expect("skipped"),
        None
    );
}
