//! Installed system font family discovery for desktop platforms.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::SystemFontInfo;

use super::environment::Environment;

/// Lists installed font families on this desktop machine, deduplicated and sorted by name.
#[must_use]
pub fn list_system_fonts(env: &Environment, home: &Path) -> Vec<SystemFontInfo> {
    let mut families: BTreeMap<String, SystemFontInfo> = BTreeMap::new();

    #[cfg(target_os = "linux")]
    if let Some(output) = run_fc_list(env) {
        parse_fc_list_output(&output, &mut families);
    }

    if families.is_empty() {
        for dir in system_font_dirs(env, home) {
            scan_font_dir(&dir, 0, &mut families);
        }
    }

    let mut result: Vec<SystemFontInfo> = families.into_values().collect();
    result.sort_by_key(|a| a.family.to_lowercase());
    result
}

#[cfg(target_os = "linux")]
fn run_fc_list(env: &Environment) -> Option<String> {
    let mut cmd = Command::new("fc-list");
    cmd.args(["--format=%{family}\t%{spacing}\n"])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    if let Some(path) = env.get("PATH") {
        cmd.env("PATH", path);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

/// Parses `fc-list --format=%{family}\t%{spacing}\n` output into `families`.
pub(crate) fn parse_fc_list_output(output: &str, families: &mut BTreeMap<String, SystemFontInfo>) {
    for line in output.lines() {
        let mut parts = line.splitn(2, '\t');
        let raw_names = parts.next().unwrap_or("").trim();
        let spacing = parts
            .next()
            .and_then(|value| value.trim().parse::<u32>().ok())
            .unwrap_or(0);
        // fontconfig: 0 = proportional, 90 = dual, 100 = mono, 110 = charcell.
        let monospace = spacing >= 100;

        for candidate in raw_names.split(',') {
            let trimmed = candidate.trim();
            if is_usable_family_name(trimmed) {
                insert_family(families, trimmed, monospace);
                // Prefer the primary family alias per font face to avoid duplicate localized rows.
                break;
            }
        }
    }
}

fn is_usable_family_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.starts_with('@')
        && !name.chars().any(char::is_control)
}

fn insert_family(families: &mut BTreeMap<String, SystemFontInfo>, family: &str, monospace: bool) {
    let key = family.to_ascii_lowercase();
    if let Some(existing) = families.get_mut(&key) {
        existing.monospace |= monospace;
    } else {
        families.insert(
            key,
            SystemFontInfo {
                family: family.to_owned(),
                monospace,
            },
        );
    }
}

fn system_font_dirs(env: &Environment, home: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/System/Library/Fonts"));
        dirs.push(PathBuf::from("/Library/Fonts"));
        dirs.push(home.join("Library/Fonts"));
    }
    #[cfg(target_os = "windows")]
    {
        let windir = env
            .get("WINDIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        dirs.push(windir.join("Fonts"));
        if let Some(local) = env.get("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local).join(r"Microsoft\Windows\Fonts"));
        }
    }
    #[cfg(target_os = "linux")]
    {
        let _ = env;
        dirs.push(PathBuf::from("/usr/share/fonts"));
        dirs.push(PathBuf::from("/usr/local/share/fonts"));
        dirs.push(home.join(".local/share/fonts"));
        dirs.push(home.join(".fonts"));
    }
    dirs
}

const MAX_SCAN_DEPTH: usize = 5;

fn scan_font_dir(dir: &Path, depth: usize, families: &mut BTreeMap<String, SystemFontInfo>) {
    if depth > MAX_SCAN_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            scan_font_dir(&path, depth + 1, families);
            continue;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        if !matches!(
            ext.to_ascii_lowercase().as_str(),
            "ttf" | "otf" | "ttc" | "otc"
        ) {
            continue;
        }
        if let Ok(mut file) = File::open(&path) {
            for info in read_sfnt_families(&mut file) {
                if is_usable_family_name(&info.family) {
                    insert_family(families, &info.family, info.monospace);
                }
            }
        }
    }
}

/// Reads family names and monospace flags from an OpenType/TrueType/TTC stream via seeking.
pub(crate) fn read_sfnt_families<R: Read + Seek>(reader: &mut R) -> Vec<SystemFontInfo> {
    let mut header = [0u8; 12];
    if reader.seek(SeekFrom::Start(0)).is_err() || reader.read_exact(&mut header).is_err() {
        return Vec::new();
    }

    if &header[0..4] == b"ttcf" {
        let num_fonts = u32::from_be_bytes([header[8], header[9], header[10], header[11]]);
        let capped = num_fonts.min(64);
        let mut offsets = Vec::with_capacity(capped as usize);
        let mut buf = [0u8; 4];
        for _ in 0..capped {
            if reader.read_exact(&mut buf).is_err() {
                break;
            }
            offsets.push(u64::from(u32::from_be_bytes(buf)));
        }
        let mut out = Vec::new();
        for offset in offsets {
            if let Some(info) = read_single_sfnt_face(reader, offset) {
                out.push(info);
            }
        }
        return out;
    }

    read_single_sfnt_face(reader, 0).into_iter().collect()
}

fn read_single_sfnt_face<R: Read + Seek>(reader: &mut R, offset: u64) -> Option<SystemFontInfo> {
    reader.seek(SeekFrom::Start(offset)).ok()?;
    let mut header = [0u8; 12];
    reader.read_exact(&mut header).ok()?;

    let sfnt = &header[0..4];
    if sfnt != b"\x00\x01\x00\x00" && sfnt != b"OTTO" && sfnt != b"true" && sfnt != b"typ1" {
        return None;
    }

    let num_tables = usize::from(u16::from_be_bytes([header[4], header[5]])).min(128);
    let mut name_loc: Option<(u64, usize)> = None;
    let mut post_loc: Option<(u64, usize)> = None;
    let mut os2_loc: Option<(u64, usize)> = None;

    let mut record = [0u8; 16];
    for _ in 0..num_tables {
        reader.read_exact(&mut record).ok()?;
        let tag = &record[0..4];
        let tbl_offset = u64::from(u32::from_be_bytes([
            record[8], record[9], record[10], record[11],
        ]));
        let tbl_len = u32::from_be_bytes([record[12], record[13], record[14], record[15]]) as usize;
        match tag {
            b"name" => name_loc = Some((tbl_offset, tbl_len)),
            b"post" => post_loc = Some((tbl_offset, tbl_len)),
            b"OS/2" => os2_loc = Some((tbl_offset, tbl_len)),
            _ => {}
        }
    }

    let (name_off, name_len) = name_loc?;
    if !(6..=2 * 1024 * 1024).contains(&name_len) {
        return None;
    }
    reader.seek(SeekFrom::Start(name_off)).ok()?;
    let mut name_data = vec![0u8; name_len];
    reader.read_exact(&mut name_data).ok()?;
    let family = extract_family_name(&name_data)?;

    let mut monospace = false;
    if let Some((post_off, post_len)) = post_loc
        && post_len >= 16
        && reader.seek(SeekFrom::Start(post_off)).is_ok()
    {
        let mut post_hdr = [0u8; 16];
        if reader.read_exact(&mut post_hdr).is_ok() {
            let is_fixed_pitch =
                u32::from_be_bytes([post_hdr[12], post_hdr[13], post_hdr[14], post_hdr[15]]);
            if is_fixed_pitch != 0 {
                monospace = true;
            }
        }
    }
    if !monospace
        && let Some((os2_off, os2_len)) = os2_loc
        && os2_len >= 42
        && reader.seek(SeekFrom::Start(os2_off + 32)).is_ok()
    {
        // OS/2 panose[10] starts at byte 32; panose[3] == 9 means Monospaced.
        let mut panose = [0u8; 10];
        if reader.read_exact(&mut panose).is_ok() && panose[3] == 9 {
            monospace = true;
        }
    }

    Some(SystemFontInfo { family, monospace })
}

fn extract_family_name(name_table: &[u8]) -> Option<String> {
    if name_table.len() < 6 {
        return None;
    }
    let count = usize::from(u16::from_be_bytes([name_table[2], name_table[3]]));
    let string_offset = usize::from(u16::from_be_bytes([name_table[4], name_table[5]]));
    if string_offset > name_table.len() {
        return None;
    }

    // Prefer typographic family (ID 16) over legacy family (ID 1), and English Windows/Unicode over Mac.
    let mut best: Option<(u8, String)> = None;
    for i in 0..count {
        let base = 6 + i * 12;
        if base + 12 > name_table.len() {
            break;
        }
        let platform_id = u16::from_be_bytes([name_table[base], name_table[base + 1]]);
        let encoding_id = u16::from_be_bytes([name_table[base + 2], name_table[base + 3]]);
        let language_id = u16::from_be_bytes([name_table[base + 4], name_table[base + 5]]);
        let name_id = u16::from_be_bytes([name_table[base + 6], name_table[base + 7]]);
        let length = usize::from(u16::from_be_bytes([
            name_table[base + 8],
            name_table[base + 9],
        ]));
        let offset = usize::from(u16::from_be_bytes([
            name_table[base + 10],
            name_table[base + 11],
        ]));

        if name_id != 1 && name_id != 16 {
            continue;
        }
        let start = string_offset.checked_add(offset)?;
        let end = start.checked_add(length)?;
        if end > name_table.len() {
            continue;
        }
        let raw = &name_table[start..end];

        let decoded = if platform_id == 3 || platform_id == 0 {
            decode_utf16_be(raw)
        } else if platform_id == 1 && encoding_id == 0 {
            Some(raw.iter().map(|&b| char::from(b)).collect::<String>())
        } else {
            None
        };

        let Some(text) = decoded else {
            continue;
        };
        let trimmed = text.trim();
        if trimmed.is_empty() {
            continue;
        }

        let id_score: u8 = if name_id == 16 { 4 } else { 0 };
        let lang_score: u8 = if (platform_id == 3 && language_id == 0x0409)
            || (platform_id == 0)
            || (platform_id == 1 && language_id == 0)
        {
            2
        } else {
            0
        };
        let plat_score: u8 = u8::from(platform_id == 3);
        let score = id_score + lang_score + plat_score;

        if best.as_ref().is_none_or(|(prev, _)| score > *prev) {
            best = Some((score, trimmed.to_owned()));
        }
    }

    best.map(|(_, value)| value)
}

fn decode_utf16_be(bytes: &[u8]) -> Option<String> {
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|chunk| u16::from_be_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16(&units).ok()
}

#[cfg(test)]
mod tests;
