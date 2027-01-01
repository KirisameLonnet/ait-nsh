//! The projects, workspaces and agents of a host, kept in step with its daemon.

use serde_json::{Map, Value, json};

/// A directory of a daemon.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Directory {
    Projects,
    Workspaces,
    Agents,
}

impl Directory {
    pub(super) const ALL: [Self; 3] = [Self::Projects, Self::Workspaces, Self::Agents];

    /// The method that lists it.
    pub(super) const fn method(self) -> &'static str {
        match self {
            Self::Projects => "project.list.request",
            Self::Workspaces => "workspace.list.request",
            Self::Agents => "agent.list.request",
        }
    }

    /// The directory an event updates.
    pub(super) fn of_event(method: &str) -> Option<Self> {
        Some(match method {
            "project.update" => Self::Projects,
            "workspace.update" => Self::Workspaces,
            "agent.update" => Self::Agents,
            _ => return None,
        })
    }

    /// The entity of an update or a row, and the id of a removal.
    const fn fields(self) -> (&'static str, &'static str) {
        match self {
            Self::Projects => ("project", "projectId"),
            Self::Workspaces => ("workspace", "id"),
            Self::Agents => ("agent", "agentId"),
        }
    }
}

/// A change of a directory.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Change {
    /// It has exactly these entities.
    Replace(Vec<Value>),
    /// This entity is new or changed.
    Upsert(Value),
    /// The entity of this id went.
    Remove(String),
}

/// How far a directory is.
#[derive(Debug, Default)]
pub(super) struct Checkpoint {
    /// The daemon's numbering; a restart begins another.
    generation: Option<String>,
    head: u64,
    /// A list is on its way: updates wait for it.
    held: Option<Vec<Value>>,
    /// The last list failed: the next demand asks again.
    failed: bool,
    /// A list was answered at least once.
    loaded: bool,
}

impl Checkpoint {
    /// Begins a list: returns its parameters.
    pub(super) fn begin(&mut self, directory: Directory, options: ListOptions) -> Value {
        self.held = Some(Vec::new());
        self.failed = false;
        let mut params = Map::new();
        if options.sync {
            let cursor = self.generation.as_ref().map_or_else(
                || json!({}),
                |generation| json!({ "generation": generation, "afterSeq": self.head }),
            );
            params.insert("sync".to_owned(), cursor);
        }
        if options.subscribe && directory != Directory::Projects {
            params.insert("subscribe".to_owned(), json!({}));
        }
        if directory == Directory::Agents {
            params.insert("scope".to_owned(), json!("active"));
            if options.observed {
                params.insert("includeObserved".to_owned(), json!(true));
            }
        }
        Value::Object(params)
    }

    /// Ends a list with its answer: the changes to apply, held updates included.
    pub(super) fn finish(&mut self, directory: Directory, answer: &Value) -> Vec<Change> {
        let (entity, _) = directory.fields();
        let rows = answer
            .get("entries")
            .or_else(|| answer.get("projects"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            // An agent's row is `{agent, project}`; the others are the entity itself.
            .map(|row| row.get(entity).filter(|value| value.is_object()).unwrap_or(row))
            .cloned();
        let sync = answer.get("sync");
        let text = |key: &str| sync.and_then(|sync| sync.get(key)).and_then(Value::as_str);
        let mut changes = if text("mode") == Some("changes") {
            let removals = sync
                .and_then(|sync| sync.get("removals"))
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|removal| removal.get("id").and_then(Value::as_str))
                .map(|id| Change::Remove(id.to_owned()));
            // Removals first: an id removed and made again is among the rows.
            removals.chain(rows.map(Change::Upsert)).collect()
        } else {
            vec![Change::Replace(rows.collect())]
        };
        self.loaded = true;
        self.generation = text("generation").map(str::to_owned);
        self.head = sync
            .and_then(|sync| sync.get("headSeq"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        for update in self.held.take().unwrap_or_default() {
            if let Update::Apply(change) = self.update(directory, &update) {
                changes.push(change);
            }
        }
        changes
    }

    /// Forgets a list that failed; the next one starts over from the same place.
    pub(super) fn abandon(&mut self) {
        self.held = None;
    }

    /// The daemon refused or lost a list.
    pub(super) fn fail(&mut self) {
        self.abandon();
        self.failed = true;
    }

    /// Whether the directory was ever read.
    pub(super) const fn loaded(&self) -> bool {
        self.loaded
    }

    /// Whether the directory is still to be read.
    pub(super) const fn failed(&self) -> bool {
        self.failed
    }

    /// Takes an update event.
    pub(super) fn update(&mut self, directory: Directory, params: &Value) -> Update {
        if let Some(held) = &mut self.held {
            held.push(params.clone());
            return Update::Nothing;
        }
        let generation = params.get("generation").and_then(Value::as_str);
        if generation.is_some()
            && self.generation.is_some()
            && generation != self.generation.as_deref()
        {
            return Update::Stale;
        }
        if let Some(seq) = params.get("seq").and_then(Value::as_u64) {
            if seq <= self.head {
                return Update::Nothing;
            }
            self.head = seq;
        }
        let (entity, id) = directory.fields();
        let change = if params.get("kind").and_then(Value::as_str) == Some("remove") {
            params
                .get(id)
                .and_then(Value::as_str)
                .map(|id| Change::Remove(id.to_owned()))
        } else {
            params
                .get(entity)
                .filter(|value| value.is_object())
                .map(|value| Change::Upsert(value.clone()))
        };
        change.map_or(Update::Nothing, Update::Apply)
    }
}

/// What a list may ask of the host.
#[derive(Debug, Clone, Copy)]
pub(super) struct ListOptions {
    /// It numbers its changes.
    pub(super) sync: bool,
    /// It tells later changes.
    pub(super) subscribe: bool,
    /// It lists agents a provider runs by itself.
    pub(super) observed: bool,
}

/// What an update event asks for.
#[derive(Debug, PartialEq)]
pub(super) enum Update {
    /// Known already, or waiting for a list.
    Nothing,
    /// Apply it.
    Apply(Change),
    /// The numbering began anew: list again.
    Stale,
}

#[cfg(test)]
mod tests;
