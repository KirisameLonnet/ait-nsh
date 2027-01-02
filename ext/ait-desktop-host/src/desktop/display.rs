//! Display physical-dimension and OS text-scale discovery for desktop platforms.
//!
//! Pure safe Rust (`unsafe_code = "forbid"`), zero extra C-library link dependencies:
//! - Linux physical dimensions come from DRM sysfs EDID (`/sys/class/drm/card*-*/edid`)
//!   supplemented by compositor queries (`niri`, `hyprctl`, `swaymsg`, `wlr-randr`, `xrandr`).
//! - Linux system text scale mirrors GTK4 (`GDK_DPI_SCALE`, `gsettings`, `gtk-4.0/settings.ini`,
//!   `gtk-3.0/settings.ini`, `xrdb`) so user font-size overrides can multiply rather than overwrite
//!   the OS text scale without flashing.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::process::{Command, Stdio};

use nsh_core::desktop::DisplayId;

use crate::{MonitorPhysicalInfo, SystemDisplayInfo};

use super::environment::Environment;

const EDID_HEADER: [u8; 8] = [0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00];

/// Reads OS text scale and connected monitor physical dimensions on desktop platforms.
#[must_use]
pub fn read_display_info(env: &Environment, home: &Path) -> SystemDisplayInfo {
    #[cfg(target_os = "linux")]
    {
        read_linux_display_info(env, home)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (env, home);
        SystemDisplayInfo {
            system_font_scale: None,
            monitors: Vec::new(),
        }
    }
}

/// Computes the 16-hex-digit NSH `DisplayId` matching `nsh-platform-linux::window::monitor_id`.
#[must_use]
pub(crate) fn display_id_hex(name: &str) -> String {
    format!("{:016x}", DisplayId::from_name(name.as_bytes()).0)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedEdid {
    pub(crate) width_mm: u32,
    pub(crate) height_mm: u32,
    pub(crate) model_name: Option<String>,
}

/// Extracts physical dimensions (mm) and optional monitor product name from raw EDID bytes.
///
/// Prefers the first Detailed Timing Descriptor's millimeter fields (bytes 66–68), which match
/// GTK4's `gdk_monitor_get_width_mm`/`height_mm` to the millimeter, and falls back to the basic
/// display parameters (bytes 21–22, cm × 10) when DTD dimensions are zero.
#[must_use]
pub(crate) fn parse_edid(bytes: &[u8]) -> Option<ParsedEdid> {
    if bytes.len() < 128 || bytes[0..8] != EDID_HEADER {
        return None;
    }

    let mut width_mm: u32 = 0;
    let mut height_mm: u32 = 0;
    let mut model_name: Option<String> = None;

    for idx in 0..4 {
        let off = 54 + idx * 18;
        let block = &bytes[off..off + 18];
        if block[0] != 0 || block[1] != 0 {
            // Detailed Timing Descriptor: exact mm in bytes 12..=14.
            if width_mm == 0 && height_mm == 0 {
                let w = u32::from(block[12]) | (u32::from(block[14] >> 4) << 8);
                let h = u32::from(block[13]) | (u32::from(block[14] & 0x0F) << 8);
                if w > 0 && h > 0 {
                    width_mm = w;
                    height_mm = h;
                }
            }
        } else if block[3] == 0xFC && model_name.is_none() {
            // Monitor Name descriptor (ASCII terminated by 0x0A or padded with spaces).
            let raw = &block[5..18];
            let end = raw
                .iter()
                .position(|&b| b == 0x0A || b == 0x00)
                .unwrap_or(raw.len());
            if let Ok(text) = std::str::from_utf8(&raw[..end]) {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    model_name = Some(trimmed.to_owned());
                }
            }
        }
    }

    if width_mm == 0 || height_mm == 0 {
        let w_cm = u32::from(bytes[21]);
        let h_cm = u32::from(bytes[22]);
        if w_cm > 0 && h_cm > 0 {
            width_mm = w_cm * 10;
            height_mm = h_cm * 10;
        }
    }

    Some(ParsedEdid {
        width_mm,
        height_mm,
        model_name,
    })
}

/// Strips the DRM `card<N>-` prefix from a sysfs connector directory name.
pub(crate) fn drm_connector_name(dir_name: &str) -> Option<&str> {
    let rest = dir_name.strip_prefix("card")?;
    let dash = rest.find('-')?;
    if dash == 0 || !rest[..dash].bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let connector = &rest[dash + 1..];
    (!connector.is_empty()).then_some(connector)
}

/// Builds alternative connector aliases (e.g. DRM `HDMI-A-1` ↔ X11 `HDMI-1`, EDID model name).
pub(crate) fn alt_display_ids_for(connector: &str, model_name: Option<&str>) -> Vec<String> {
    let mut ids = Vec::new();
    let primary = display_id_hex(connector);
    let mut push = |name: &str| {
        if !name.is_empty() {
            let id = display_id_hex(name);
            if id != primary && !ids.contains(&id) {
                ids.push(id);
            }
        }
    };
    if let Some(suffix) = connector.strip_prefix("HDMI-A-") {
        push(&format!("HDMI-{suffix}"));
    } else if let Some(suffix) = connector.strip_prefix("HDMI-")
        && !suffix.starts_with("A-")
    {
        push(&format!("HDMI-A-{suffix}"));
    }
    if let Some(model) = model_name {
        push(model);
    }
    ids
}

#[derive(Debug, Clone)]
struct MonitorRecord {
    connector: String,
    model_name: Option<String>,
    width_mm: u32,
    height_mm: u32,
    logical_width: Option<u32>,
    logical_height: Option<u32>,
    scale_factor: Option<f64>,
}

fn merge_monitor(map: &mut BTreeMap<String, MonitorRecord>, incoming: MonitorRecord) {
    if let Some(existing) = map.get_mut(&incoming.connector) {
        if existing.width_mm == 0 && incoming.width_mm > 0 {
            existing.width_mm = incoming.width_mm;
        }
        if existing.height_mm == 0 && incoming.height_mm > 0 {
            existing.height_mm = incoming.height_mm;
        }
        if existing.model_name.is_none() {
            existing.model_name = incoming.model_name;
        }
        if incoming.logical_width.is_some() {
            existing.logical_width = incoming.logical_width;
        }
        if incoming.logical_height.is_some() {
            existing.logical_height = incoming.logical_height;
        }
        if incoming.scale_factor.is_some() {
            existing.scale_factor = incoming.scale_factor;
        }
    } else {
        map.insert(incoming.connector.clone(), incoming);
    }
}

/// Scans a DRM sysfs root (typically `/sys/class/drm`) for connected monitors and EDID sizes.
#[cfg(test)]
pub(crate) fn scan_drm_sysfs(drm_root: &Path) -> Vec<MonitorPhysicalInfo> {
    let mut map = BTreeMap::new();
    collect_drm_sysfs(drm_root, &mut map);
    records_to_infos(map)
}

fn collect_drm_sysfs(drm_root: &Path, map: &mut BTreeMap<String, MonitorRecord>) {
    let Ok(entries) = std::fs::read_dir(drm_root) else {
        return;
    };
    for entry in entries.flatten() {
        let name_os = entry.file_name();
        let Some(dir_name) = name_os.to_str() else {
            continue;
        };
        let Some(connector) = drm_connector_name(dir_name) else {
            continue;
        };
        let path = entry.path();
        let Ok(status) = std::fs::read_to_string(path.join("status")) else {
            continue;
        };
        if status.trim() != "connected" {
            continue;
        }
        let parsed = std::fs::read(path.join("edid"))
            .ok()
            .and_then(|bytes| parse_edid(&bytes));
        let (width_mm, height_mm, model_name) = match parsed {
            Some(edid) => (edid.width_mm, edid.height_mm, edid.model_name),
            None => (0, 0, None),
        };
        merge_monitor(
            map,
            MonitorRecord {
                connector: connector.to_owned(),
                model_name,
                width_mm,
                height_mm,
                logical_width: None,
                logical_height: None,
                scale_factor: None,
            },
        );
    }
}

fn records_to_infos(map: BTreeMap<String, MonitorRecord>) -> Vec<MonitorPhysicalInfo> {
    map.into_values()
        .map(|rec| MonitorPhysicalInfo {
            display_id: display_id_hex(&rec.connector),
            alt_display_ids: alt_display_ids_for(&rec.connector, rec.model_name.as_deref()),
            width_mm: rec.width_mm,
            height_mm: rec.height_mm,
            logical_width: rec.logical_width,
            logical_height: rec.logical_height,
            scale_factor: rec.scale_factor,
        })
        .collect()
}

/// Parses `niri msg -j outputs` JSON into monitor records.
#[cfg(test)]
pub(crate) fn parse_niri_outputs_json(json_str: &str) -> Vec<MonitorPhysicalInfo> {
    let mut map = BTreeMap::new();
    collect_niri_outputs_json(json_str, &mut map);
    records_to_infos(map)
}

fn collect_niri_outputs_json(json_str: &str, map: &mut BTreeMap<String, MonitorRecord>) {
    let Ok(serde_json::Value::Object(root)) = serde_json::from_str::<serde_json::Value>(json_str)
    else {
        return;
    };
    for (connector, entry) in root {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let model_name = obj
            .get("model")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let (width_mm, height_mm) = obj
            .get("physical_size")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                let w = u32::try_from(arr.first()?.as_u64()?).ok()?;
                let h = u32::try_from(arr.get(1)?.as_u64()?).ok()?;
                Some((w, h))
            })
            .unwrap_or((0, 0));
        let logical = obj.get("logical").and_then(|v| v.as_object());
        let logical_width = logical
            .and_then(|l| l.get("width"))
            .and_then(serde_json::Value::as_u64)
            .and_then(|v| u32::try_from(v).ok());
        let logical_height = logical
            .and_then(|l| l.get("height"))
            .and_then(serde_json::Value::as_u64)
            .and_then(|v| u32::try_from(v).ok());
        let scale_factor = logical
            .and_then(|l| l.get("scale"))
            .and_then(serde_json::Value::as_f64)
            .filter(|s| s.is_finite() && *s > 0.0);

        merge_monitor(
            map,
            MonitorRecord {
                connector,
                model_name,
                width_mm,
                height_mm,
                logical_width,
                logical_height,
                scale_factor,
            },
        );
    }
}

/// Parses `hyprctl monitors -j` JSON into monitor records.
#[cfg(test)]
pub(crate) fn parse_hyprland_monitors_json(json_str: &str) -> Vec<MonitorPhysicalInfo> {
    let mut map = BTreeMap::new();
    collect_hyprland_monitors_json(json_str, &mut map);
    records_to_infos(map)
}

fn collect_hyprland_monitors_json(json_str: &str, map: &mut BTreeMap<String, MonitorRecord>) {
    let Ok(serde_json::Value::Array(items)) = serde_json::from_str::<serde_json::Value>(json_str)
    else {
        return;
    };
    for item in items {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(connector) = obj
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let model_name = obj
            .get("model")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let width_mm = obj
            .get("physicalWidth")
            .and_then(serde_json::Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
            .unwrap_or(0);
        let height_mm = obj
            .get("physicalHeight")
            .and_then(serde_json::Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
            .unwrap_or(0);
        let scale_factor = obj
            .get("scale")
            .and_then(serde_json::Value::as_f64)
            .filter(|s| s.is_finite() && *s > 0.0);
        let phys_w = obj.get("width").and_then(serde_json::Value::as_f64);
        let phys_h = obj.get("height").and_then(serde_json::Value::as_f64);
        let scale = scale_factor.unwrap_or(1.0);
        let logical_width = phys_w.and_then(|w| {
            let v = (w / scale).round();
            #[allow(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "bounded to positive finite u32 range before conversion"
            )]
            (v.is_finite() && (1.0..=f64::from(u32::MAX)).contains(&v)).then_some(v as u32)
        });
        let logical_height = phys_h.and_then(|h| {
            let v = (h / scale).round();
            #[allow(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "bounded to positive finite u32 range before conversion"
            )]
            (v.is_finite() && (1.0..=f64::from(u32::MAX)).contains(&v)).then_some(v as u32)
        });

        merge_monitor(
            map,
            MonitorRecord {
                connector: connector.to_owned(),
                model_name,
                width_mm,
                height_mm,
                logical_width,
                logical_height,
                scale_factor,
            },
        );
    }
}

/// Parses `xrandr --query` text output into monitor records.
#[cfg(test)]
pub(crate) fn parse_xrandr_output(text: &str) -> Vec<MonitorPhysicalInfo> {
    let mut map = BTreeMap::new();
    collect_xrandr_output(text, &mut map);
    records_to_infos(map)
}

fn collect_xrandr_output(text: &str, map: &mut BTreeMap<String, MonitorRecord>) {
    for line in text.lines() {
        let mut tokens = line.split_whitespace();
        let Some(connector) = tokens.next() else {
            continue;
        };
        if tokens.next() != Some("connected") {
            continue;
        }
        let rest: Vec<&str> = tokens.collect();
        let mut logical_width = None;
        let mut logical_height = None;
        let mut width_mm = 0u32;
        let mut height_mm = 0u32;

        for token in &rest {
            if logical_width.is_none()
                && let Some((dims, _pos)) = token.split_once('+')
                && let Some((w_str, h_str)) = dims.split_once('x')
                && let (Ok(w), Ok(h)) = (w_str.parse::<u32>(), h_str.parse::<u32>())
            {
                logical_width = Some(w);
                logical_height = Some(h);
            }
        }
        // Tail format: `530mm x 290mm`
        if rest.len() >= 3 {
            for win in rest.windows(3) {
                if win[1] == "x"
                    && let (Some(w_str), Some(h_str)) =
                        (win[0].strip_suffix("mm"), win[2].strip_suffix("mm"))
                    && let (Ok(w), Ok(h)) = (w_str.parse::<u32>(), h_str.parse::<u32>())
                {
                    width_mm = w;
                    height_mm = h;
                }
            }
        }

        merge_monitor(
            map,
            MonitorRecord {
                connector: connector.to_owned(),
                model_name: None,
                width_mm,
                height_mm,
                logical_width,
                logical_height,
                scale_factor: None,
            },
        );
    }
}

/// Parses `gtk-xft-dpi=<1024ths of dpi>` from a GTK `settings.ini` file into a scale over 96 dpi.
#[must_use]
pub(crate) fn parse_gtk_settings_ini_font_scale(contents: &str) -> Option<f64> {
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('#') || trimmed.starts_with(';') {
            continue;
        }
        let Some((key, val)) = trimmed.split_once('=') else {
            continue;
        };
        if key.trim() == "gtk-xft-dpi"
            && let Ok(raw) = val.trim().parse::<i32>()
            && raw > 0
        {
            return Some(f64::from(raw) / 1024.0 / 96.0);
        }
    }
    None
}

/// Parses `Xft.dpi: <dpi>` from `xrdb -query` output into a scale over 96 dpi.
#[must_use]
pub(crate) fn parse_xrdb_font_scale(contents: &str) -> Option<f64> {
    for line in contents.lines() {
        let trimmed = line.trim();
        let Some((key, val)) = trimmed.split_once(':') else {
            continue;
        };
        if key.trim() == "Xft.dpi"
            && let Ok(dpi) = val.trim().parse::<f64>()
            && dpi.is_finite()
            && dpi > 0.0
        {
            return Some(dpi / 96.0);
        }
    }
    None
}

/// Parses `gsettings get org.gnome.desktop.interface text-scaling-factor` output.
#[must_use]
pub(crate) fn parse_gsettings_text_scale(output: &str) -> Option<f64> {
    let val = output.trim().parse::<f64>().ok()?;
    (val.is_finite() && val > 0.0 && val <= 4.0).then_some(val)
}

#[cfg(target_os = "linux")]
fn run_command_stdout(env: &Environment, program: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stderr(Stdio::null());
    for key in [
        "PATH",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "NIRI_SOCKET",
        "HYPRLAND_INSTANCE_SIGNATURE",
        "SWAYSOCK",
    ] {
        if let Some(val) = env.get(key) {
            cmd.env(key, val);
        }
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

#[cfg(target_os = "linux")]
fn read_linux_system_font_scale(env: &Environment, home: &Path) -> Option<f64> {
    let gdk_dpi_scale = env
        .get("GDK_DPI_SCALE")
        .and_then(|raw| raw.to_str())
        .and_then(|raw| raw.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0 && *v <= 4.0);

    let config_root = env
        .get("XDG_CONFIG_HOME")
        .filter(|s| !s.is_empty())
        .map_or_else(|| home.join(".config"), PathBuf::from);

    let mut base: Option<f64> = None;

    // 1. GTK 4 / GTK 3 settings.ini (`gtk-xft-dpi`)
    for rel in ["gtk-4.0/settings.ini", "gtk-3.0/settings.ini"] {
        if let Ok(contents) = std::fs::read_to_string(config_root.join(rel))
            && let Some(scale) = parse_gtk_settings_ini_font_scale(&contents)
        {
            base = Some(scale);
            break;
        }
    }

    // 2. GNOME / portal GSettings (`text-scaling-factor`)
    if base.is_none()
        && let Some(out) = run_command_stdout(
            env,
            "gsettings",
            &["get", "org.gnome.desktop.interface", "text-scaling-factor"],
        )
        && let Some(scale) = parse_gsettings_text_scale(&out)
    {
        base = Some(scale);
    }

    // 3. X11 xrdb (`Xft.dpi`)
    if base.is_none()
        && env.get("DISPLAY").is_some()
        && let Some(out) = run_command_stdout(env, "xrdb", &["-query"])
        && let Some(scale) = parse_xrdb_font_scale(&out)
    {
        base = Some(scale);
    }

    match (base, gdk_dpi_scale) {
        (Some(b), Some(m)) => Some(b * m),
        (Some(b), None) => Some(b),
        (None, Some(m)) => Some(m),
        (None, None) => None,
    }
}

#[cfg(target_os = "linux")]
fn read_linux_display_info(env: &Environment, home: &Path) -> SystemDisplayInfo {
    let mut map = BTreeMap::new();
    collect_drm_sysfs(Path::new("/sys/class/drm"), &mut map);

    if env.get("NIRI_SOCKET").is_some()
        && let Some(out) = run_command_stdout(env, "niri", &["msg", "-j", "outputs"])
    {
        collect_niri_outputs_json(&out, &mut map);
    } else if env.get("HYPRLAND_INSTANCE_SIGNATURE").is_some()
        && let Some(out) = run_command_stdout(env, "hyprctl", &["monitors", "-j"])
    {
        collect_hyprland_monitors_json(&out, &mut map);
    } else if env.get("WAYLAND_DISPLAY").is_none()
        && env.get("DISPLAY").is_some()
        && let Some(out) = run_command_stdout(env, "xrandr", &["--query"])
    {
        collect_xrandr_output(&out, &mut map);
    }

    SystemDisplayInfo {
        system_font_scale: read_linux_system_font_scale(env, home),
        monitors: records_to_infos(map),
    }
}

#[cfg(test)]
mod tests;
