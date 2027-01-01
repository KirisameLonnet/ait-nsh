use serde_json::{Value, json};

use super::*;

fn parse(document: &Value) -> ThemeDocument {
    parse_theme_document(&document.to_string())
        .map_err(|(error, _)| error)
        .expect("a theme")
}

fn refusal(text: &str) -> String {
    parse_theme_document(text).expect_err("refused").0.code
}

#[test]
fn a_theme_is_completed_with_derived_tokens() {
    let theme = parse(&json!({
        "label": "Ink",
        "cssVars": { "light": { "background": "#ffffff", "foreground": "0 0% 0%" } },
        "ait": { "terminal": { "light": { "cursor": "#123456" } } }
    }));
    let light = &theme.css_vars["light"];
    assert_eq!(light["foreground"], "#000000");
    assert_eq!(light["ait-sidebar"], "#fafafa");
    assert_eq!(light["ait-surface-4"], "#dbdbdb");
    assert_eq!(light["success"], "#15803d");
    assert_eq!(light["ait-status-failed"], light["destructive"]);
    assert_eq!(theme.css_vars["dark"]["background"], "#09090b");
    assert_eq!(theme.terminal_light.cursor, "#123456");
    assert!(
        theme
            .issues
            .iter()
            .any(|issue| issue.path == "cssVars.dark")
    );
}

#[test]
fn unreadable_text_is_noted_not_changed() {
    let theme = parse(&json!({
        "cssVars": { "dark": { "background": "#000000", "foreground": "#222222" } }
    }));
    assert_eq!(theme.css_vars["dark"]["foreground"], "#222222");
    assert!(
        theme
            .issues
            .iter()
            .any(|issue| issue.path == "cssVars.dark.foreground")
    );
}

#[test]
fn what_is_no_theme_or_loads_something_is_refused() {
    assert_eq!(refusal("[]"), "core_theme_invalid");
    assert_eq!(refusal("{"), "core_theme_invalid");
    assert_eq!(
        refusal(r#"{"cssVars":{"theme":{"radius":"1px"}}}"#),
        "core_theme_invalid"
    );
    assert_eq!(
        refusal(r##"{"light":{"background":"#fff"}}"##),
        "core_theme_invalid"
    );
    let url = json!({ "light": {
        "background": "#fff", "foreground": "#000", "font": "URL(https://x)"
    }});
    assert_eq!(refusal(&url.to_string()), "core_theme_invalid");
    let large = format!("{{\"pad\":\"{}\"}}", "x".repeat(256 * 1024));
    assert_eq!(refusal(&large), "core_theme_invalid");
}

#[test]
fn a_written_theme_reads_back() {
    let theme = parse(&json!({
        "id": "Ink", "label": "Ink",
        "light": { "background": "#ffffff", "foreground": "#000000" }
    }));
    let again = parse(&serde_json::from_str(&stringify_theme_document(&theme)).expect("JSON"));
    assert_eq!((again.id, again.css_vars), (theme.id, theme.css_vars));
}

#[test]
fn colors_nsh_cannot_read_are_omitted_and_noted() {
    let theme = parse(&json!({
        "light": {
            "background": "oklch(100% 0 0)", "foreground": "rgb(0, 0, 0)",
            "primary": "lab(50% 0 0)", "accent": "var(--primary)", "radius": "0.5rem"
        }
    }));
    let light = &theme.css_vars["light"];
    assert_eq!(light["background"], "oklch(100% 0 0)");
    assert_eq!(light["ait-surface-4"], "#dbdbdb");
    assert_eq!(light["accent"], "var(--primary)");
    assert_eq!(light["primary"], "#18181b");
    assert!(
        theme
            .issues
            .iter()
            .any(|issue| issue.path == "cssVars.light.primary")
    );
    assert!(
        !theme
            .issues
            .iter()
            .any(|issue| issue.path == "cssVars.light.radius")
    );
}
