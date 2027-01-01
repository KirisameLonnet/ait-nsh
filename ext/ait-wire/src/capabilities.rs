//! Optional behaviors, by the names a client and a daemon give them.

/// Behaviors a client declares. Declare only what the client implements.
pub mod client {
    /// Subscriptions belong to the connection that made them.
    pub const OWNED_SUBSCRIPTIONS: &str = "owned_subscriptions";
    /// Session events arrive only after a subscription.
    pub const EXPLICIT_EVENT_SUBSCRIPTIONS: &str = "explicit_event_subscriptions";
    /// Provider ids unknown to the client are accepted.
    pub const ALL_PROVIDERS: &str = "all_providers";
    /// Agent streams arrive only for the agents in view.
    pub const SELECTIVE_AGENT_TIMELINE: &str = "selective_agent_timeline";
    /// The `reasoning_merge` values are understood.
    pub const REASONING_MERGE_ENUM: &str = "reasoning_merge_enum";
    /// Mode icons unknown to the client are accepted.
    pub const CUSTOM_MODE_ICONS: &str = "custom_mode_icons";
    /// Terminal snapshots carry soft-wrap flags.
    pub const TERMINAL_REFLOWABLE_SNAPSHOT: &str = "terminal_reflowable_snapshot";
    /// Child agents a provider owns are understood.
    pub const PROVIDER_SUBAGENTS: &str = "provider_subagents";
    /// Timelines of child agents arrive projected.
    pub const PROJECTED_SUBAGENT_TIMELINE: &str = "projected_subagent_timeline";
    /// Project updates are understood.
    pub const PROJECT_UPDATES: &str = "project_updates";
    /// Provider snapshots arrive with shared thinking sets.
    pub const COMPACT_PROVIDER_SNAPSHOTS: &str = "compact_provider_snapshots";
    /// Provider snapshots may arrive as a reference to known content.
    pub const PROVIDER_SNAPSHOT_REFERENCES: &str = "provider_snapshot_references";
    /// A replaced timeline is announced, not replayed.
    pub const TIMELINE_REPLACEMENT_INVALIDATION: &str = "timeline_replacement_invalidation";
    /// Notification items of a timeline are understood.
    pub const TIMELINE_NOTIFICATIONS: &str = "timeline_notifications";
    /// Plugin items of a timeline are understood.
    pub const PLUGIN_TIMELINE_ITEMS: &str = "plugin_timeline_items";
    /// A blocked workspace setup is understood.
    pub const WORKSPACE_SETUP_BLOCKED: &str = "workspace_setup_blocked";
    /// The client serves browser automation.
    pub const BROWSER_HOST: &str = "browser_host";
}

/// Behaviors a daemon declares in `server_info.features`.
pub mod server {
    /// One connection carries every capability.
    pub const SINGLE_CONNECTION: &str = "ait-rust-single-v1";
    /// Messages above 1 MiB may arrive in chunks, and uploads are acknowledged.
    pub const CLIENT_MESSAGE_CHUNKS: &str = "client-message-chunks-v1";
    /// A browser host may bind itself to workspaces.
    pub const WORKSPACE_BROWSER_TOOLS: &str = "workspace-browser-tools-v1";
    /// Creation receipts can be looked up by idempotency key.
    pub const CREATION_LIFECYCLE: &str = "creation-lifecycle-v1";
    /// Directories synchronize from a cursor.
    pub const DIRECTORY_SYNC: &str = "directory-sync-v1";
    /// Directories push updates to subscribers.
    pub const DIRECTORY_SUBSCRIPTIONS: &str = "directory-subscriptions-v1";
    /// Timeline reads may be answered from a cache.
    pub const TIMELINE_CACHED_READS: &str = "agent-timeline-cached-reads-v1";
}
