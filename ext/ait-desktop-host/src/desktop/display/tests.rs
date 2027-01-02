use super::*;

fn build_synthetic_edid(
    dtd_width_mm: u32,
    dtd_height_mm: u32,
    basic_width_cm: u8,
    basic_height_cm: u8,
    model_name: Option<&str>,
) -> [u8; 128] {
    let mut edid = [0u8; 128];
    edid[0..8].copy_from_slice(&EDID_HEADER);
    edid[21] = basic_width_cm;
    edid[22] = basic_height_cm;

    if dtd_width_mm > 0 || dtd_height_mm > 0 {
        // Non-zero pixel clock marks a Detailed Timing Descriptor.
        edid[54] = 0x56;
        edid[55] = 0x5E;
        edid[54 + 12] = u8::try_from(dtd_width_mm & 0xFF).unwrap_or(0);
        edid[54 + 13] = u8::try_from(dtd_height_mm & 0xFF).unwrap_or(0);
        edid[54 + 14] =
            u8::try_from((((dtd_width_mm >> 8) & 0x0F) << 4) | ((dtd_height_mm >> 8) & 0x0F))
                .unwrap_or(0);
    }

    if let Some(name) = model_name {
        let off = 72;
        edid[off + 3] = 0xFC;
        let bytes = name.as_bytes();
        let len = bytes.len().min(12);
        edid[off + 5..off + 5 + len].copy_from_slice(&bytes[..len]);
        edid[off + 5 + len] = 0x0A;
    }

    edid
}

#[test]
fn parses_exact_dtd_mm_and_model_name_from_edid() {
    let edid = build_synthetic_edid(530, 290, 53, 29, Some("U2424D"));
    let parsed = parse_edid(&edid).expect("valid EDID");
    assert_eq!(parsed.width_mm, 530);
    assert_eq!(parsed.height_mm, 290);
    assert_eq!(parsed.model_name.as_deref(), Some("U2424D"));
}

#[test]
fn falls_back_to_basic_cm_when_dtd_mm_missing() {
    let edid = build_synthetic_edid(0, 0, 60, 34, None);
    let parsed = parse_edid(&edid).expect("valid EDID");
    assert_eq!(parsed.width_mm, 600);
    assert_eq!(parsed.height_mm, 340);
}

#[test]
fn rejects_corrupt_or_short_edid() {
    assert_eq!(parse_edid(&[0u8; 32]), None);
    assert_eq!(parse_edid(&[0u8; 128]), None);
}

#[test]
fn parses_drm_connector_names() {
    assert_eq!(drm_connector_name("card1-DP-1"), Some("DP-1"));
    assert_eq!(drm_connector_name("card0-eDP-1"), Some("eDP-1"));
    assert_eq!(drm_connector_name("card1-HDMI-A-1"), Some("HDMI-A-1"));
    assert_eq!(drm_connector_name("card1"), None);
    assert_eq!(drm_connector_name("renderD128"), None);
}

#[test]
fn parses_niri_outputs_json_for_2560x1440_530x290() {
    let raw = r#"{
      "DP-1": {
        "name": "DP-1",
        "make": "Example",
        "model": "Q24G2",
        "physical_size": [530, 290],
        "logical": { "x": 0, "y": 0, "width": 2560, "height": 1440, "scale": 1.0 }
      }
    }"#;
    let monitors = parse_niri_outputs_json(raw);
    assert_eq!(monitors.len(), 1);
    let mon = &monitors[0];
    assert_eq!(mon.display_id, display_id_hex("DP-1"));
    assert!(mon.alt_display_ids.contains(&display_id_hex("Q24G2")));
    assert_eq!(mon.width_mm, 530);
    assert_eq!(mon.height_mm, 290);
    assert_eq!(mon.logical_width, Some(2560));
    assert_eq!(mon.logical_height, Some(1440));
    assert_eq!(mon.scale_factor, Some(1.0));
}

#[test]
fn parses_hyprland_monitors_json() {
    let raw = r#"[
      {
        "name": "DP-2",
        "model": "U2723QE",
        "width": 3840,
        "height": 2160,
        "scale": 1.5,
        "physicalWidth": 597,
        "physicalHeight": 336
      }
    ]"#;
    let monitors = parse_hyprland_monitors_json(raw);
    assert_eq!(monitors.len(), 1);
    assert_eq!(monitors[0].display_id, display_id_hex("DP-2"));
    assert_eq!(monitors[0].width_mm, 597);
    assert_eq!(monitors[0].height_mm, 336);
    assert_eq!(monitors[0].logical_width, Some(2560));
    assert_eq!(monitors[0].logical_height, Some(1440));
    assert_eq!(monitors[0].scale_factor, Some(1.5));
}

#[test]
fn parses_xrandr_connected_monitors() {
    let raw = "Screen 0: minimum 320 x 200, current 2560 x 1440\n\
               DP-1 connected primary 2560x1440+0+0 (normal left inverted right x axis y axis) 530mm x 290mm\n\
               HDMI-1 disconnected (normal left inverted right x axis y axis)\n";
    let monitors = parse_xrandr_output(raw);
    assert_eq!(monitors.len(), 1);
    assert_eq!(monitors[0].display_id, display_id_hex("DP-1"));
    assert_eq!(monitors[0].width_mm, 530);
    assert_eq!(monitors[0].height_mm, 290);
    assert_eq!(monitors[0].logical_width, Some(2560));
    assert_eq!(monitors[0].logical_height, Some(1440));
}

#[test]
fn parses_gtk_settings_xrdb_and_gsettings_font_scales() {
    assert_eq!(
        parse_gtk_settings_ini_font_scale("[Settings]\ngtk-xft-dpi=122880\n"),
        Some(1.25)
    );
    assert_eq!(
        parse_gtk_settings_ini_font_scale("[Settings]\n# gtk-xft-dpi=122880\ngtk-xft-dpi=-1\n"),
        None
    );
    assert_eq!(parse_xrdb_font_scale("Xft.dpi:\t120\n"), Some(1.25));
    assert_eq!(parse_gsettings_text_scale("1.25\n"), Some(1.25));
    assert_eq!(parse_gsettings_text_scale("0\n"), None);
}

#[test]
fn scans_drm_sysfs_connected_monitors_and_skips_disconnected() {
    let dir = std::env::temp_dir().join(format!(
        "ait-drm-test-{}",
        std::process::id()
    ));
    let dp1 = dir.join("card1-DP-1");
    let hdmi1 = dir.join("card1-HDMI-A-1");
    std::fs::create_dir_all(&dp1).expect("create dp1 dir");
    std::fs::create_dir_all(&hdmi1).expect("create hdmi1 dir");
    std::fs::write(dp1.join("status"), "connected\n").expect("write status");
    std::fs::write(
        dp1.join("edid"),
        build_synthetic_edid(530, 290, 53, 29, Some("Q24G2")),
    )
    .expect("write edid");
    std::fs::write(hdmi1.join("status"), "disconnected\n").expect("write disconnected");

    let monitors = scan_drm_sysfs(&dir);
    assert_eq!(monitors.len(), 1);
    assert_eq!(monitors[0].display_id, display_id_hex("DP-1"));
    assert_eq!(monitors[0].width_mm, 530);
    assert_eq!(monitors[0].height_mm, 290);
    let _ = std::fs::remove_dir_all(&dir);
}
