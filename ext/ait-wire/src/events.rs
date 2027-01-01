//! The two spellings of session events: a subscription names a kind, an event names a method.

/// Kinds whose spelling differs from their method.
const KINDS: [(&str, &str); 6] = [
    ("provider.snapshot.update", "providers_snapshot_update"),
    ("agent.attention.required", "agent_attention_required"),
    ("agent.permission.request", "agent_permission_request"),
    ("agent.permission.resolved", "agent_permission_resolved"),
    ("terminal.attention.required", "terminal_attention_required"),
    ("checkout.status.update", "checkout_status_update"),
];

/// The kind to subscribe to for events of `method`.
#[must_use]
pub fn session_event_kind(method: &str) -> &str {
    KINDS
        .iter()
        .find(|(name, _)| *name == method)
        .map_or(method, |(_, kind)| kind)
}

/// The method behind the name an event arrived with.
#[must_use]
pub fn session_event_method(name: &str) -> &str {
    if name == "agent_stream" {
        return "agent.stream";
    }
    KINDS
        .iter()
        .find(|(_, kind)| *kind == name)
        .map_or(name, |(method, _)| method)
}

#[cfg(test)]
mod tests;
