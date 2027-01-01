use crate::{
    color::ResolvedTerminalPalette,
    emulator::{
        CellFlags, EmulatorBackend, EmulatorEvent, GridPoint, SelectionRange, TerminalEmulator,
        create_emulator, pure::PureVtEmulator,
    },
};

fn assert_common_vt_behavior(emu: &mut dyn TerminalEmulator) {
    let palette = ResolvedTerminalPalette::default();

    // Feed SGR 16-color, 256-color, TrueColor, bold/underline, OSC 2 title, BEL, and OSC 8 link.
    emu.feed(b"\x1b]2;Ait Shell\x07\x07");
    emu.feed(b"\x1b[1;31mRED\x1b[0m \x1b[38;5;46mG256\x1b[0m \x1b[38;2;12;34;56mRGB\x1b[0m\r\n");
    emu.feed(b"\x1b]8;;https://ait.example/docs\x1b\\docs\x1b]8;;\x1b\\\r\n");
    emu.feed(b"\x1b[?2004h\x1b[?1h");

    assert_eq!(emu.title(), "Ait Shell");
    let events = emu.take_events();
    assert!(
        events
            .iter()
            .any(|e| matches!(e, EmulatorEvent::TitleChange(t) if t == "Ait Shell")),
        "expected TitleChange event, got {events:?}"
    );
    assert!(
        events.iter().any(|e| matches!(e, EmulatorEvent::Bell)),
        "expected Bell event, got {events:?}"
    );

    let modes = emu.modes();
    assert!(modes.bracketed_paste);
    assert!(modes.application_cursor);

    let snap = emu.snapshot(&palette, 1);
    let r_cell = snap.cell(0, 0).expect("cell (0,0)");
    assert_eq!(r_cell.ch, 'R');
    assert!(r_cell.flags.contains(CellFlags::BOLD));
    assert_eq!(r_cell.fg, palette.palette_256[1]);

    let g_cell = snap.cell(4, 0).expect("cell (4,0)");
    assert_eq!(g_cell.ch, 'G');
    assert_eq!(g_cell.fg, palette.palette_256[46]);

    let rgb_cell = snap.cell(9, 0).expect("cell (9,0)");
    assert_eq!(rgb_cell.ch, 'R');
    assert_eq!(rgb_cell.fg, [12, 34, 56, 0xff]);

    assert_eq!(
        emu.hyperlink_at(1, 1).as_deref(),
        Some("https://ait.example/docs")
    );
    assert_eq!(emu.hyperlink_at(10, 1), None);

    // Selection and text extraction.
    emu.set_selection(Some(SelectionRange {
        start: GridPoint::new(0, 0),
        end: GridPoint::new(0, 7),
    }));
    assert_eq!(emu.selected_text(), "RED G256");

    emu.select_all();
    let selected = emu.selected_text();
    assert!(selected.contains("RED G256 RGB"));
    assert!(selected.contains("docs"));

    // Reset clears screen and scrollback.
    emu.reset();
    assert_eq!(emu.scrollback_len(), 0);
    assert!(emu.all_text().trim().is_empty());
}

fn assert_scrollback_and_find(emu: &mut dyn TerminalEmulator) {
    for i in 0..20 {
        let line = if i == 2 || i == 15 {
            format!("match-target line {i:02}\r\n")
        } else {
            format!("filler line {i:02}\r\n")
        };
        emu.feed(line.as_bytes());
    }

    assert!(emu.scrollback_len() >= 10);
    assert_eq!(emu.viewport_offset(), 0);

    emu.scroll_viewport(-5);
    assert!(emu.viewport_offset() > 0);

    emu.scroll_to_end();
    assert_eq!(emu.viewport_offset(), 0);

    // Forward search finds both occurrences and steps through them.
    let first = emu.find("MATCH-TARGET", false);
    assert_eq!(first.total, 2);
    assert_eq!(first.current_index, Some(0));
    let first_row = first.current.expect("first match").start.abs_row;

    let second = emu.find("MATCH-TARGET", false);
    assert_eq!(second.total, 2);
    assert_eq!(second.current_index, Some(1));
    let second_row = second.current.expect("second match").start.abs_row;
    assert!(second_row > first_row);

    // Reverse search steps back to match 0.
    let back = emu.find("MATCH-TARGET", true);
    assert_eq!(back.total, 2);
    assert_eq!(back.current_index, Some(0));
    assert_eq!(back.current.expect("back match").start.abs_row, first_row);
}

#[test]
fn pure_vt_handles_sgr_osc_links_selection_and_reset() {
    let mut emu = PureVtEmulator::new(40, 8, 200);
    assert_eq!(emu.backend(), EmulatorBackend::PureRust);
    assert_common_vt_behavior(&mut emu);
}

#[test]
fn pure_vt_handles_scrollback_alt_screen_and_search() {
    let mut emu = PureVtEmulator::new(40, 6, 100);
    assert_scrollback_and_find(&mut emu);

    // Alternate screen isolates buffer and restores primary screen on exit.
    emu.reset();
    emu.feed(b"primary-screen");
    emu.feed(b"\x1b[?1049hALT-SCREEN");
    assert!(emu.modes().alternate_screen);
    assert!(emu.all_text().contains("ALT-SCREEN"));

    emu.feed(b"\x1b[?1049l");
    assert!(!emu.modes().alternate_screen);
    assert!(emu.all_text().contains("primary-screen"));
    assert!(!emu.all_text().contains("ALT-SCREEN"));
}

#[test]
fn pure_vt_handles_cursor_movement_dsr_and_split_utf8() {
    let mut emu = PureVtEmulator::new(20, 5, 50);
    // Split multi-byte UTF-8 ("中" = E4 B8 AD) across two feed chunks.
    emu.feed(&[0xe4, 0xb8]);
    emu.feed(&[0xad, b'!']);
    assert_eq!(emu.line_text(0), "中!");

    // Cursor positioning and DSR query reply.
    emu.feed(b"\x1b[3;5H\x1b[6n");
    let events = emu.take_events();
    assert!(
        events
            .iter()
            .any(|e| matches!(e, EmulatorEvent::PtyWrite(bytes) if bytes == b"\x1b[3;5R")),
        "expected DSR reply ESC[3;5R, got {events:?}"
    );

    emu.resize(30, 10);
    assert_eq!(emu.cols(), 30);
    assert_eq!(emu.rows(), 10);
}

#[test]
fn factory_selects_expected_backend_for_build_features() {
    let emu = create_emulator(80, 24, 1000);
    #[cfg(all(not(target_arch = "wasm32"), feature = "ghostty"))]
    assert_eq!(emu.backend(), EmulatorBackend::Ghostty);
    #[cfg(not(all(not(target_arch = "wasm32"), feature = "ghostty")))]
    assert_eq!(emu.backend(), EmulatorBackend::PureRust);
}

#[cfg(all(not(target_arch = "wasm32"), feature = "ghostty"))]
#[test]
fn ghostty_vt_handles_sgr_osc_links_selection_and_reset() {
    let mut emu =
        crate::emulator::ghostty::GhosttyEmulator::new(40, 8, 200).expect("ghostty init failed");
    assert_eq!(emu.backend(), EmulatorBackend::Ghostty);
    assert_common_vt_behavior(&mut emu);
}

#[cfg(all(not(target_arch = "wasm32"), feature = "ghostty"))]
#[test]
fn ghostty_vt_handles_scrollback_search_and_pty_reply() {
    let mut emu =
        crate::emulator::ghostty::GhosttyEmulator::new(40, 6, 100).expect("ghostty init failed");
    assert_scrollback_and_find(&mut emu);

    emu.reset();
    emu.feed(b"\x1b[2;4H\x1b[6n");
    let events = emu.take_events();
    assert!(
        events
            .iter()
            .any(|e| matches!(e, EmulatorEvent::PtyWrite(bytes) if bytes == b"\x1b[2;4R")),
        "expected ghostty DSR reply ESC[2;4R, got {events:?}"
    );

    emu.resize(50, 12);
    assert_eq!(emu.cols(), 50);
    assert_eq!(emu.rows(), 12);
}

mod conformance;
