use serde_json::json;

use super::{Change, Checkpoint, Directory, ListOptions, Update};

const OPTIONS: ListOptions = ListOptions {
    sync: true,
    subscribe: true,
    observed: false,
};

#[test]
fn a_list_carries_the_cursor_of_the_last_one() {
    let mut checkpoint = Checkpoint::default();
    let params = checkpoint.begin(Directory::Agents, OPTIONS);
    assert_eq!(
        params,
        json!({"sync": {}, "subscribe": {}, "scope": "active"})
    );
    let changes = checkpoint.finish(
        Directory::Agents,
        &json!({
            "entries": [{"agent": {"id": "a"}, "project": {}}],
            "sync": {"generation": "g1", "headSeq": 4, "mode": "snapshot"},
        }),
    );
    assert_eq!(changes, [Change::Replace(vec![json!({"id": "a"})])]);
    let params = checkpoint.begin(Directory::Projects, OPTIONS);
    assert_eq!(params, json!({"sync": {"generation": "g1", "afterSeq": 4}}));
}

#[test]
fn updates_wait_for_the_list_and_old_ones_are_dropped() {
    let mut checkpoint = Checkpoint::default();
    checkpoint.begin(Directory::Workspaces, OPTIONS);
    let update = |seq: u64| json!({"kind": "upsert", "workspace": {"id": "w"}, "generation": "g1", "seq": seq});
    for seq in [3, 6] {
        assert_eq!(
            checkpoint.update(Directory::Workspaces, &update(seq)),
            Update::Nothing
        );
    }
    let changes = checkpoint.finish(
        Directory::Workspaces,
        &json!({
            "entries": [],
            "sync": {"generation": "g1", "headSeq": 5, "mode": "changes",
                     "removals": [{"id": "gone", "seq": 5}]},
        }),
    );
    assert_eq!(
        changes,
        [
            Change::Remove("gone".to_owned()),
            Change::Upsert(json!({"id": "w"})),
        ]
    );
    let restarted = json!({"kind": "remove", "id": "w", "generation": "g2", "seq": 1});
    assert_eq!(
        checkpoint.update(Directory::Workspaces, &restarted),
        Update::Stale
    );
}
