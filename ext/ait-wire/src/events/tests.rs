use super::*;

#[test]
fn kinds_and_methods_map_both_ways() {
    for (method, kind) in KINDS {
        assert_eq!(session_event_kind(method), kind);
        assert_eq!(session_event_method(kind), method);
    }
}

#[test]
fn other_names_stay_and_streams_have_no_kind() {
    assert_eq!(session_event_kind("project.update"), "project.update");
    assert_eq!(session_event_method("project.update"), "project.update");
    assert_eq!(session_event_method("agent_stream"), "agent.stream");
}
