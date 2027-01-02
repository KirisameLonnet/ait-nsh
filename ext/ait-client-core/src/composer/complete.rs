//! What `@` and `/` offer: where they apply, how answers read, how entries rank.

use serde_json::Value;

use super::{CommandSource, Suggestion, SuggestionTrigger};

/// The `@` or `/` word the caret is in, in UTF-16 offsets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Trigger {
    pub(super) kind: SuggestionTrigger,
    pub(super) start: u32,
    pub(super) end: u32,
    pub(super) query: String,
}

/// A command of the provider.
#[derive(Debug, Clone)]
pub(super) struct Command {
    name: String,
    aliases: Vec<String>,
    description: String,
    argument_hint: String,
    skill: bool,
    /// Where it comes from; a shortcut of the same name may replace a `builtin` one.
    source: String,
    /// Whether the command shows in the `/` autocomplete menu.
    menu_visible: bool,
}

#[derive(Default)]
pub(super) struct Commands {
    pub(super) entries: Vec<Command>,
    pub(super) fetched_at_ms: Option<f64>,
    pub(super) ownership_applicable: Option<bool>,
    pub(super) ownership_complete: bool,
}

/// Parsed answer of `agent.commands.list(.v2).request`.
pub(super) struct ParsedCommands {
    pub(super) entries: Vec<Command>,
    pub(super) ownership_applicable: Option<bool>,
    pub(super) ownership_complete: bool,
}

/// Ownership state of the provider's command catalog, matching upstream `CommandOwnership`.
#[derive(Debug, Clone, Copy)]
pub(super) enum CommandOwnership<'a> {
    Legacy,
    Unavailable,
    Complete(&'a [Command]),
}

/// How `/btw` should be handled, matching upstream `routeBtwCommand`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum BtwRoute {
    Side,
    Native,
    Uncertain,
}

pub(super) struct ClientCommand {
    pub(super) name: String,
    pub(super) arguments: String,
}

/// The shortcuts of this client: name, aliases, description.
const SHORTCUTS: [(&str, &[&str], &str); 2] = [
    ("exit", &["quit", "q"], "Archive the current agent"),
    (
        "clear",
        &["new"],
        "Archive this agent and start a fresh draft",
    ),
];
const SIDE_QUESTION: &str = "btw";

pub(super) fn utf16_len(text: &str) -> u32 {
    u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX)
}

pub(super) fn utf16_to_byte_offset(text: &str, offset: u32) -> usize {
    let mut seen = 0;
    for (at, character) in text.char_indices() {
        if seen >= offset {
            return at;
        }
        seen += u32::try_from(character.len_utf16()).unwrap_or(1);
    }
    text.len()
}

fn breaks_word(character: char) -> bool {
    character.is_whitespace() || character == '"' || character == '\''
}

/// A file mention wins over a command. `@` applies anywhere; `/` at the start or after a space.
pub(super) fn detect_trigger(text: &str, caret: u32) -> Option<Trigger> {
    let before = &text[..utf16_to_byte_offset(text, caret)];
    let found = |kind, at: usize| Trigger {
        kind,
        start: utf16_len(&before[..at]),
        end: utf16_len(before),
        query: before[at + 1..].to_owned(),
    };
    let word = before.rfind(breaks_word).map_or(0, |at| {
        at + before[at..].chars().next().map_or(1, char::len_utf8)
    });
    if let Some(at) = before[word..].rfind('@') {
        return Some(found(SuggestionTrigger::At, word + at));
    }
    let slash = before.rfind('/')?;
    let starts = before[..slash]
        .chars()
        .next_back()
        .is_none_or(char::is_whitespace);
    (starts && !before[slash + 1..].contains(breaks_word))
        .then(|| found(SuggestionTrigger::Slash, slash))
}

pub(super) fn parse_commands(answer: &Value) -> ParsedCommands {
    let text = |value: &Value, key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    let entries = answer
        .get("commands")
        .and_then(Value::as_array)
        .map(|commands| {
            commands
                .iter()
                .filter_map(|command| {
                    let name = text(command, "name");
                    let aliases = command
                        .get("menuAliases")
                        .or_else(|| command.get("aliases"))
                        .and_then(Value::as_array)
                        .map(|aliases| {
                            aliases
                                .iter()
                                .filter_map(|alias| alias.as_str().map(str::to_owned))
                                .collect()
                        })
                        .unwrap_or_default();
                    (!name.is_empty()).then(|| Command {
                        aliases,
                        description: text(command, "description"),
                        argument_hint: text(command, "argumentHint"),
                        skill: text(command, "kind") == "skill",
                        source: text(command, "source"),
                        menu_visible: command.get("menuVisible").and_then(Value::as_bool)
                            != Some(false),
                        name,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let ownership_applicable = answer.get("ownershipApplicable").and_then(Value::as_bool);
    let ownership_complete = answer.get("ownershipComplete").and_then(Value::as_bool) == Some(true);
    ParsedCommands {
        entries,
        ownership_applicable,
        ownership_complete,
    }
}

pub(super) fn parse_files(answer: &Value) -> Vec<Suggestion> {
    answer
        .get("entries")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| {
                    let path = entry.get("path").and_then(Value::as_str)?.to_owned();
                    Some(match entry.get("kind").and_then(Value::as_str)? {
                        "directory" => Suggestion::Directory {
                            id: format!("directory:{path}"),
                            path,
                        },
                        _ => Suggestion::File {
                            id: format!("file:{path}"),
                            path,
                        },
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The host ranked them.
pub(super) fn file_suggestions(files: &[Suggestion]) -> Vec<Suggestion> {
    files.to_vec()
}

impl Command {
    fn answers_to(&self, name: &str) -> bool {
        let matches = |candidate: &str| candidate.trim_end_matches(':').eq_ignore_ascii_case(name);
        matches(&self.name) || self.aliases.iter().any(|alias| matches(alias))
    }
}

/// Derives `CommandOwnership` from host capability and catalog flags, matching upstream
/// `commandOwnershipForCatalog`.
pub(super) fn command_ownership(
    supports_ownership: bool,
    commands: &Commands,
) -> CommandOwnership<'_> {
    if !supports_ownership || commands.ownership_applicable == Some(false) {
        return CommandOwnership::Legacy;
    }
    if commands.ownership_applicable == Some(true) && commands.ownership_complete {
        CommandOwnership::Complete(&commands.entries)
    } else {
        CommandOwnership::Unavailable
    }
}

/// Whether the provider has its own command of that name: its command wins.
fn claimed(commands: &[Command], name: &str) -> bool {
    commands
        .iter()
        .any(|command| command.source != "builtin" && command.answers_to(name))
}

/// Decides `/btw` routing from command ownership, matching upstream `routeBtwCommand`:
/// - Legacy hosts / providers (`ownershipApplicable: false`) always route `/btw` to side questions.
/// - Ownership-capable providers with an explicit `builtin` or user-owned source route to native.
/// - Missing/ambiguous source or unavailable catalog is `Uncertain` (never queued as a prompt).
pub(super) fn route_btw(ownership: CommandOwnership<'_>) -> BtwRoute {
    const OWN: [&str; 7] = [
        "extension",
        "skill",
        "custom",
        "file",
        "project",
        "template",
        "prompt",
    ];
    let commands = match ownership {
        CommandOwnership::Legacy => return BtwRoute::Side,
        CommandOwnership::Unavailable => return BtwRoute::Uncertain,
        CommandOwnership::Complete(commands) => commands,
    };
    let claims: Vec<&Command> = commands
        .iter()
        .filter(|command| command.answers_to(SIDE_QUESTION))
        .collect();
    if claims.is_empty() {
        return BtwRoute::Side;
    }
    let all_builtin = claims.iter().all(|command| command.source == "builtin");
    let all_native = claims
        .iter()
        .all(|command| command.skill || OWN.contains(&command.source.as_str()));
    if all_builtin || all_native {
        BtwRoute::Native
    } else {
        BtwRoute::Uncertain
    }
}

fn rank(query: &str, name: &str) -> Option<u8> {
    let name = name.to_ascii_lowercase();
    if name == query {
        Some(0)
    } else if name.starts_with(query) {
        Some(1)
    } else {
        name.contains(query).then_some(2)
    }
}

/// The commands a `/` offers, best first. In the middle of a text only skills apply.
pub(super) fn command_suggestions(
    trigger: &Trigger,
    commands: &[Command],
    shortcuts: bool,
    ownership: CommandOwnership<'_>,
) -> Vec<Suggestion> {
    let start = trigger.start == 0;
    let btw_is_side = route_btw(ownership) == BtwRoute::Side;
    let suggestion = |name: &str, description: &str, hint: &str, source| Suggestion::Command {
        id: format!("{source:?}:{name}"),
        name: name.to_owned(),
        description: (!description.is_empty()).then(|| description.to_owned()),
        argument_hint: (!hint.is_empty()).then(|| hint.to_owned()),
        source,
    };
    let mut all: Vec<(Vec<&str>, Suggestion)> = Vec::new();
    if start && shortcuts {
        for (name, aliases, description) in SHORTCUTS {
            if !claimed(commands, name) {
                let names = std::iter::once(name).chain(aliases.iter().copied());
                let entry = suggestion(name, description, "", CommandSource::Client);
                all.push((names.collect(), entry));
            }
        }
        if btw_is_side {
            let entry = suggestion(
                SIDE_QUESTION,
                "Ask a quick side question",
                "[question]",
                CommandSource::Client,
            );
            all.push((vec![SIDE_QUESTION], entry));
        }
    }
    // Hide the provider's `/btw` entry when Ait owns `/btw` as a side question.
    let hidden = |command: &Command| {
        !command.menu_visible || (btw_is_side && command.answers_to(SIDE_QUESTION))
    };
    for command in commands
        .iter()
        .filter(|command| (start || command.skill) && !hidden(command))
    {
        let names = std::iter::once(command.name.as_str())
            .chain(command.aliases.iter().map(String::as_str));
        let source = if command.skill {
            CommandSource::Skill
        } else {
            CommandSource::Host
        };
        let entry = suggestion(
            &command.name,
            &command.description,
            &command.argument_hint,
            source,
        );
        all.push((names.collect(), entry));
    }
    let query = trigger.query.to_ascii_lowercase();
    if query.is_empty() {
        return all.into_iter().map(|(_, entry)| entry).collect();
    }
    let mut ranked: Vec<(u8, &str, Suggestion)> = all
        .into_iter()
        .filter_map(|(names, entry)| {
            let best = names.iter().filter_map(|name| rank(&query, name)).min()?;
            Some((best, names[0], entry))
        })
        .collect();
    ranked.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)));
    ranked.into_iter().map(|(_, _, entry)| entry).collect()
}

/// Syntactically parses `/btw question`, `/btw: question`, or `/btw` alone (case-insensitive).
/// Paths like `/btw/file` or words like `/btwx` are not side questions.
pub(super) fn parse_btw(text: &str) -> Option<ClientCommand> {
    let after_slash = text.strip_prefix('/')?;
    if !after_slash
        .get(..SIDE_QUESTION.len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(SIDE_QUESTION))
    {
        return None;
    }
    let rest = &after_slash[SIDE_QUESTION.len()..];
    let separator = |character: char| character.is_whitespace() || character == ':';
    if !(rest.is_empty() || rest.starts_with(separator)) {
        return None;
    }
    Some(ClientCommand {
        name: SIDE_QUESTION.to_owned(),
        arguments: rest.trim_start_matches(separator).trim_end().to_owned(),
    })
}

/// The shortcut a whole message is: `/exit`, `/clear` and their aliases.
pub(super) fn client_command(text: &str, commands: &[Command]) -> Option<ClientCommand> {
    let rest = text.strip_prefix('/')?;
    let (word, arguments) = rest
        .split_once(char::is_whitespace)
        .map_or((rest, ""), |(word, more)| (word, more.trim()));
    let (name, ..) = SHORTCUTS
        .iter()
        .find(|(name, aliases, _)| *name == word || aliases.contains(&word))?;
    (arguments.is_empty() && !claimed(commands, word)).then(|| ClientCommand {
        name: (*name).to_owned(),
        arguments: String::new(),
    })
}

#[cfg(test)]
mod tests;
