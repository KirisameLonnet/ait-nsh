//! Terminal key encoding and safe bracketed-paste serialization.

use crate::emulator::EmulatorModes;

/// Encodes a symbolic key name (such as `"escape"`, `"tab"`, `"up"`, `"ctrl+c"`, `"alt+left"`,
/// `"shift+tab"`, `"f5"`, or a single character) into the VT byte sequence expected by a PTY.
///
/// Returns `None` for empty or unrecognized symbolic names.
#[must_use]
pub(crate) fn encode_key_name(key: &str, modes: EmulatorModes) -> Option<Vec<u8>> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Fast path for a single printable character (including uppercase letters).
    if trimmed.chars().count() == 1 {
        return Some(trimmed.as_bytes().to_vec());
    }

    let lowercase = trimmed.to_ascii_lowercase();
    let (held, base) = split_modifiers(&lowercase);

    if held.is_empty() {
        return encode_unmodified_key(base, modes);
    }

    encode_modified_key(held, base, modes)
}

/// Encodes pasted text for PTY delivery, applying bracketed-paste framing when enabled
/// and neutralizing embedded bracketed-paste end sequences (`ESC [ 201~`).
#[must_use]
pub(crate) fn encode_paste(text: &str, bracketed: bool) -> Vec<u8> {
    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    {
        if let Some(encoded) = encode_paste_ghostty(text, bracketed) {
            return encoded;
        }
    }

    encode_paste_pure(text, bracketed)
}

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
fn encode_paste_ghostty(text: &str, bracketed: bool) -> Option<Vec<u8>> {
    let mut input = text.as_bytes().to_vec();
    let mut out = vec![0u8; input.len().saturating_add(32)];
    match libghostty_vt::paste::encode(&mut input, bracketed, &mut out) {
        Ok(len) => {
            out.truncate(len);
            Some(out)
        }
        Err(libghostty_vt::Error::OutOfSpace { required }) => {
            let mut retry_input = text.as_bytes().to_vec();
            out.resize(required, 0);
            libghostty_vt::paste::encode(&mut retry_input, bracketed, &mut out)
                .ok()
                .map(|len| {
                    out.truncate(len);
                    out
                })
        }
        Err(_) => None,
    }
}

/// Pure-Rust paste encoder used on non-ghostty builds, iOS, and `wasm32`.
#[must_use]
pub(crate) fn encode_paste_pure(text: &str, bracketed: bool) -> Vec<u8> {
    let sanitized = text.replace("\x1b[201~", "");
    if bracketed {
        let mut out = Vec::with_capacity(sanitized.len() + 12);
        out.extend_from_slice(b"\x1b[200~");
        for byte in sanitized.bytes() {
            // Strip NUL and stray ESC bytes that could break out of bracketed paste.
            if byte == 0x00 || byte == 0x1b {
                out.push(b' ');
            } else {
                out.push(byte);
            }
        }
        out.extend_from_slice(b"\x1b[201~");
        out
    } else {
        let normalized = sanitized.replace("\r\n", "\r").replace('\n', "\r");
        let mut out = Vec::with_capacity(normalized.len());
        for byte in normalized.bytes() {
            if byte == 0x00 || byte == 0x1b {
                out.push(b' ');
            } else {
                out.push(byte);
            }
        }
        out
    }
}

/// Interactive keyboard shortcut list bound on the GPU terminal focus surface.
#[must_use]
pub(crate) fn interactive_key_bindings(apple: bool) -> Vec<String> {
    let mut keys: Vec<String> = [
        "enter",
        "backspace",
        "tab",
        "shift+tab",
        "escape",
        "up",
        "down",
        "right",
        "left",
        "home",
        "end",
        "insert",
        "delete",
        "pageup",
        "pagedown",
        "alt+left",
        "alt+right",
        "alt+backspace",
        "shift+up",
        "shift+down",
        "shift+left",
        "shift+right",
        "ctrl+up",
        "ctrl+down",
        "ctrl+left",
        "ctrl+right",
        "f1",
        "f2",
        "f3",
        "f4",
        "f5",
        "f6",
        "f7",
        "f8",
        "f9",
        "f10",
        "f12",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();

    if apple {
        keys.push("f11".to_owned());
    }

    for ch in b'a'..=b'z' {
        let letter = char::from(ch);
        if !apple && letter == 'q' {
            continue;
        }
        keys.push(format!("ctrl+{letter}"));
    }

    keys.push("ctrl+[".to_owned());
    keys.push("ctrl+\\".to_owned());
    keys.push("ctrl+]".to_owned());
    keys.push("ctrl+space".to_owned());
    keys.push("ctrl+/".to_owned());
    keys
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct KeyMods {
    shift: bool,
    alt: bool,
    ctrl: bool,
}

impl KeyMods {
    fn is_empty(self) -> bool {
        !self.shift && !self.alt && !self.ctrl
    }

    /// xterm CSI modifier parameter: `1 + shift(1) + alt(2) + ctrl(4)`.
    fn xterm_param(self) -> u8 {
        1 + u8::from(self.shift) + (u8::from(self.alt) << 1) + (u8::from(self.ctrl) << 2)
    }
}

fn split_modifiers(input: &str) -> (KeyMods, &str) {
    let mut held = KeyMods::default();
    let mut rest = input;
    loop {
        if let Some(next) = rest
            .strip_prefix("ctrl+")
            .or_else(|| rest.strip_prefix("control+"))
        {
            held.ctrl = true;
            rest = next;
        } else if let Some(next) = rest
            .strip_prefix("alt+")
            .or_else(|| rest.strip_prefix("option+"))
            .or_else(|| rest.strip_prefix("meta+"))
        {
            held.alt = true;
            rest = next;
        } else if let Some(next) = rest.strip_prefix("shift+") {
            held.shift = true;
            rest = next;
        } else {
            break;
        }
    }
    (held, rest)
}

fn encode_unmodified_key(base: &str, modes: EmulatorModes) -> Option<Vec<u8>> {
    let bytes: &[u8] = match base {
        "escape" | "esc" => b"\x1b",
        "enter" | "return" => b"\r",
        "tab" => b"\t",
        "backspace" | "bs" => b"\x7f",
        "space" => b" ",
        "up" | "arrowup" => {
            if modes.application_cursor {
                b"\x1bOA"
            } else {
                b"\x1b[A"
            }
        }
        "down" | "arrowdown" => {
            if modes.application_cursor {
                b"\x1bOB"
            } else {
                b"\x1b[B"
            }
        }
        "right" | "arrowright" => {
            if modes.application_cursor {
                b"\x1bOC"
            } else {
                b"\x1b[C"
            }
        }
        "left" | "arrowleft" => {
            if modes.application_cursor {
                b"\x1bOD"
            } else {
                b"\x1b[D"
            }
        }
        "home" => {
            if modes.application_cursor {
                b"\x1bOH"
            } else {
                b"\x1b[H"
            }
        }
        "end" => {
            if modes.application_cursor {
                b"\x1bOF"
            } else {
                b"\x1b[F"
            }
        }
        "insert" | "ins" => b"\x1b[2~",
        "delete" | "del" => b"\x1b[3~",
        "pageup" | "pgup" => b"\x1b[5~",
        "pagedown" | "pgdn" => b"\x1b[6~",
        "f1" => b"\x1bOP",
        "f2" => b"\x1bOQ",
        "f3" => b"\x1bOR",
        "f4" => b"\x1bOS",
        "f5" => b"\x1b[15~",
        "f6" => b"\x1b[17~",
        "f7" => b"\x1b[18~",
        "f8" => b"\x1b[19~",
        "f9" => b"\x1b[20~",
        "f10" => b"\x1b[21~",
        "f11" => b"\x1b[23~",
        "f12" => b"\x1b[24~",
        _ => return None,
    };
    Some(bytes.to_vec())
}

fn encode_modified_key(held: KeyMods, base: &str, modes: EmulatorModes) -> Option<Vec<u8>> {
    if held
        == (KeyMods {
            shift: true,
            alt: false,
            ctrl: false,
        })
        && base == "tab"
    {
        return Some(b"\x1b[Z".to_vec());
    }

    if held
        == (KeyMods {
            shift: false,
            alt: true,
            ctrl: false,
        })
    {
        match base {
            "left" | "arrowleft" => return Some(b"\x1bb".to_vec()),
            "right" | "arrowright" => return Some(b"\x1bf".to_vec()),
            "backspace" | "bs" => return Some(b"\x1b\x7f".to_vec()),
            _ => {}
        }
    }

    if let Some(letter) = cursor_key_letter(base) {
        let param = held.xterm_param();
        return Some(format!("\x1b[1;{param}{letter}").into_bytes());
    }

    if let Some(tilde_code) = tilde_key_code(base) {
        let param = held.xterm_param();
        return Some(format!("\x1b[{tilde_code};{param}~").into_bytes());
    }

    if held.ctrl
        && !held.alt
        && let Some(ctrl_byte) = encode_ctrl_base(base, held.shift)
    {
        return Some(vec![ctrl_byte]);
    }

    if held.alt
        && held.ctrl
        && let Some(ctrl_byte) = encode_ctrl_base(base, held.shift)
    {
        return Some(vec![0x1b, ctrl_byte]);
    }

    if held.alt && !held.ctrl {
        if base.chars().count() == 1 {
            let mut out = Vec::with_capacity(5);
            out.push(0x1b);
            if held.shift {
                out.extend_from_slice(base.to_ascii_uppercase().as_bytes());
            } else {
                out.extend_from_slice(base.as_bytes());
            }
            return Some(out);
        }
        if let Some(inner) = encode_unmodified_key(base, modes) {
            let mut out = Vec::with_capacity(1 + inner.len());
            out.push(0x1b);
            out.extend_from_slice(&inner);
            return Some(out);
        }
    }

    if held.shift && !held.ctrl && !held.alt && base.chars().count() == 1 {
        return Some(base.to_ascii_uppercase().into_bytes());
    }

    None
}

fn cursor_key_letter(base: &str) -> Option<char> {
    match base {
        "up" | "arrowup" => Some('A'),
        "down" | "arrowdown" => Some('B'),
        "right" | "arrowright" => Some('C'),
        "left" | "arrowleft" => Some('D'),
        "home" => Some('H'),
        "end" => Some('F'),
        _ => None,
    }
}

fn tilde_key_code(base: &str) -> Option<u8> {
    match base {
        "insert" | "ins" => Some(2),
        "delete" | "del" => Some(3),
        "pageup" | "pgup" => Some(5),
        "pagedown" | "pgdn" => Some(6),
        "f5" => Some(15),
        "f6" => Some(17),
        "f7" => Some(18),
        "f8" => Some(19),
        "f9" => Some(20),
        "f10" => Some(21),
        "f11" => Some(23),
        "f12" => Some(24),
        _ => None,
    }
}

fn encode_ctrl_base(base: &str, shift: bool) -> Option<u8> {
    match base {
        "space" | "@" => Some(0x00),
        "[" => Some(0x1b),
        "\\" => Some(0x1c),
        "]" => Some(0x1d),
        "^" => Some(0x1e),
        "6" if shift => Some(0x1e),
        "_" | "/" => Some(0x1f),
        "-" if shift => Some(0x1f),
        other if other.len() == 1 => {
            let b = other.as_bytes()[0];
            if b.is_ascii_lowercase() {
                Some(b - b'a' + 1)
            } else {
                None
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests;
