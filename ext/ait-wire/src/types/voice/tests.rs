use serde_json::json;

use super::*;

#[test]
fn formats_have_one_spelling_and_several_readings() {
    assert_eq!(CAPTURE_FORMAT.to_string(), "audio/pcm;rate=16000;bits=16");
    let pcm = |rate| Ok(AudioFormat::Pcm16 { rate });
    assert_eq!("audio/pcm;rate=24000;bits=16".parse(), pcm(24_000));
    assert_eq!("Audio/PCM; rate=8000; channels=1;".parse(), pcm(8000));
    assert_eq!("audio/x-wav".parse(), Ok(AudioFormat::Wav));
    for text in [
        "",
        "audio/pcm",
        "audio/pcm;rate=0",
        "audio/pcm;rate=fast",
        "audio/pcm;rate=16000;bits=24",
        "audio/pcm;rate=16000;channels=2",
        "audio/opus",
    ] {
        assert!(text.parse::<AudioFormat>().is_err(), "{text}");
    }
}

#[test]
fn a_chunk_of_the_microphone_is_an_event_of_the_client() {
    let chunk = VoiceAudioChunk {
        audio: AudioData::new(vec![1, 2]).expect("fits"),
        format: CAPTURE_FORMAT,
        is_last: false,
    };
    assert_eq!(
        serde_json::to_value(chunk).expect("serializes"),
        json!({"audio": "AQI=", "format": "audio/pcm;rate=16000;bits=16", "isLast": false})
    );
    assert!(AudioData::new(vec![0; MAX_AUDIO_CHUNK_BYTES + 1]).is_err());
}

#[test]
fn every_event_is_read() {
    let events = [
        (
            json!({"chunk": "Hi"}),
            VoiceEvent::AssistantText("Hi".to_owned()),
        ),
        (
            json!({
                "audio": "AQI=", "format": "audio/wav", "id": "1", "isVoiceMode": true,
                "groupId": "g", "chunkIndex": 0, "isLastChunk": true,
            }),
            VoiceEvent::Audio(AudioOutput {
                audio: AudioData::new(vec![1, 2]).expect("fits"),
                format: AudioFormat::Wav,
                id: "1".to_owned(),
                is_voice_mode: true,
                group_id: Some("g".to_owned()),
                chunk_index: Some(0),
                is_last_chunk: Some(true),
            }),
        ),
        (
            json!({"text": "hello", "duration": 1.5}),
            VoiceEvent::Transcription(TranscriptionResult {
                text: "hello".to_owned(),
                language: None,
                duration: Some(1.5),
                is_low_confidence: None,
            }),
        ),
        (json!({"isSpeaking": true}), VoiceEvent::Speaking(true)),
        (
            json!({"error": "No model", "reasonCode": "missing", "retryable": false}),
            VoiceEvent::Error(VoiceError {
                error: "No model".to_owned(),
                reason_code: "missing".to_owned(),
                retryable: false,
            }),
        ),
        (json!({}), VoiceEvent::Closed),
    ];
    for (method, (params, event)) in VoiceEvent::METHODS.into_iter().zip(events) {
        let decoded = VoiceEvent::decode(method, params).expect("valid");
        assert_eq!(decoded, Some(event), "{method}");
    }
    assert_eq!(
        VoiceEvent::decode("agent.update", json!({})).expect("skipped"),
        None
    );
    assert!(VoiceEvent::decode("voice.input.state", json!({})).is_err());
}

#[test]
fn turning_voice_on_can_fail_with_a_reason() {
    let result: VoiceModeResult = serde_json::from_value(json!({
        "enabled": false, "agentId": null, "accepted": false, "error": "No model",
        "missingModelIds": ["whisper"],
    }))
    .expect("reads");
    assert!(!result.accepted);
    assert_eq!(result.missing_model_ids, ["whisper"]);
}
