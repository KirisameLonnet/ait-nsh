//! Cases every engine must pass, and, when both are built, must show alike.

use crate::{
    color::ResolvedTerminalPalette,
    emulator::{CellFlags, TerminalEmulator, pure::PureVtEmulator},
};

const COLS: u16 = 20;
const ROWS: u16 = 6;
const SCROLLBACK: usize = 100;

fn engines(cols: u16, rows: u16) -> Vec<Box<dyn TerminalEmulator>> {
    vec![
        Box::new(PureVtEmulator::new(cols, rows, SCROLLBACK)),
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        Box::new(
            crate::emulator::ghostty::GhosttyEmulator::new(cols, rows, SCROLLBACK)
                .expect("ghostty starts"),
        ),
    ]
}

/// What a user sees: text of all lines, the cells of the viewport and the cursor.
#[derive(Debug, PartialEq)]
struct Seen {
    text: String,
    cells: Vec<(char, [u8; 4], [u8; 4], u16)>,
    cursor: (u16, u16, bool),
    alternate: bool,
}

fn look(emulator: &mut dyn TerminalEmulator) -> Seen {
    let palette = ResolvedTerminalPalette::default();
    let snapshot = emulator.snapshot(&palette, 1);
    let styles = [
        CellFlags::BOLD,
        CellFlags::DIM,
        CellFlags::ITALIC,
        CellFlags::UNDERLINE,
        CellFlags::STRIKETHROUGH,
        CellFlags::INVERSE,
        CellFlags::HIDDEN,
        CellFlags::WIDE,
        CellFlags::WIDE_TAIL,
    ];
    Seen {
        text: emulator.all_text(),
        cells: snapshot
            .cells
            .iter()
            .map(|cell| {
                let flags = styles
                    .iter()
                    .filter(|flag| cell.flags.contains(**flag))
                    .sum();
                (cell.ch, cell.fg, cell.bg, flags)
            })
            .collect(),
        cursor: (
            snapshot.cursor.col,
            snapshot.cursor.row,
            snapshot.cursor.visible,
        ),
        alternate: emulator.modes().alternate_screen,
    }
}

/// Feeds `input` to every engine, whole and byte by byte, and returns what all of them show.
fn agreed(input: &[u8]) -> Seen {
    let mut seen: Vec<Seen> = Vec::new();
    for mut emulator in engines(COLS, ROWS) {
        emulator.feed(input);
        seen.push(look(emulator.as_mut()));
    }
    for mut emulator in engines(COLS, ROWS) {
        for byte in input {
            emulator.feed(std::slice::from_ref(byte));
        }
        seen.push(look(emulator.as_mut()));
    }
    let first = seen.swap_remove(0);
    for other in seen {
        assert_same(&first, &other, input);
    }
    first
}

fn assert_same(one: &Seen, other: &Seen, input: &[u8]) {
    let input = String::from_utf8_lossy(input);
    assert_eq!(one.text, other.text, "text of {input:?}");
    for (index, (a, b)) in one.cells.iter().zip(&other.cells).enumerate() {
        assert_eq!(a, b, "cell {index} of {input:?}");
    }
    assert_eq!(one.cursor, other.cursor, "cursor of {input:?}");
    assert_eq!(one.alternate, other.alternate, "screen of {input:?}");
}

fn row(seen: &Seen, row: usize) -> String {
    let cols = usize::from(COLS);
    let text: String = seen.cells[row * cols..(row + 1) * cols]
        .iter()
        .filter(|cell| cell.3 & CellFlags::WIDE_TAIL == 0)
        .map(|cell| cell.0)
        .collect();
    text.trim_end().to_owned()
}

#[test]
fn wide_and_combining_characters() {
    let seen = agreed("中文a\r\ne\u{301}x\r\n\u{1f600}!".as_bytes());
    assert_eq!(row(&seen, 0), "中文a");
    assert_eq!(seen.text, "中文a\ne\u{301}x\n\u{1f600}!");
    assert_eq!(seen.cells[1].3, CellFlags::WIDE_TAIL);
    assert_eq!(seen.cursor.0, 3);
    // A wide character that does not fit goes to the next line.
    let seen = agreed("1234567890123456789中".as_bytes());
    assert_eq!(row(&seen, 1), "中");
    // Writing over half of a wide character removes the other half.
    let seen = agreed("中\x1b[1;2Hx".as_bytes());
    assert_eq!(row(&seen, 0), " x");
}

#[test]
fn colors_and_attributes() {
    let seen = agreed(
        b"\x1b[1;2;3;4;9mA\x1b[0;7;31;44mB\x1b[0;38;5;200;48;2;1;2;3mC\x1b[0;92;103mD\
          \x1b[0;38:2:9:8:7mE\x1b[22;23mF\x1b[mG",
    );
    let palette = ResolvedTerminalPalette::default();
    assert_eq!(
        seen.cells[0].3,
        CellFlags::BOLD
            | CellFlags::DIM
            | CellFlags::ITALIC
            | CellFlags::UNDERLINE
            | CellFlags::STRIKETHROUGH
    );
    assert_eq!(seen.cells[1].1, palette.palette_256[4]);
    assert_eq!(seen.cells[2].2, [1, 2, 3, 255]);
    assert_eq!(seen.cells[3].1, palette.palette_256[10]);
    assert_eq!(seen.cells[4].1, [9, 8, 7, 255]);
    assert_eq!(seen.cells[6].1, palette.foreground);
}

#[test]
fn erasing_and_editing() {
    let seen = agreed(b"abcdefgh\x1b[1;3H\x1b[2P\x1b[2@\x1b[1X");
    assert_eq!(row(&seen, 0), "ab  efgh");
    agreed(b"\x1b[41mabc\x1b[2;1H\x1b[K\x1b[3;3H\x1b[1J\x1b[0mz");
    agreed(b"one\r\ntwo\r\nthree\x1b[1;2H\x1b[0J");
}

#[test]
fn alternate_screen() {
    let seen = agreed(b"main\x1b[?1049h\x1b[HALT\x1b[?1049l!");
    assert_eq!(seen.text, "main!");
    assert!(!seen.alternate);
    let seen = agreed(b"main\x1b[?1049h\x1b[HALT");
    assert!(seen.alternate);
    assert_eq!(row(&seen, 0), "ALT");
}

#[test]
fn scroll_region() {
    let seen = agreed(b"1\r\n2\r\n3\r\n4\r\n5\r\n6\x1b[2;4r\x1b[4;1H\n\x1b[2;1H\x1bM");
    let rows: Vec<String> = (0..6).map(|index| row(&seen, index)).collect();
    assert_eq!(rows, ["1", "", "3", "4", "5", "6"]);
    agreed(b"1\r\n2\r\n3\r\n4\x1b[2;3r\x1b[2;1H\x1b[L\x1b[3;1H\x1b[M\x1b[r\x1b[2S\x1b[1T");
}

#[test]
fn resizing_reflows_wrapped_lines() {
    let input = b"abcdefghijklmnopqrstuvwxy\r\nshort\r\n$ ";
    let mut narrow = Vec::new();
    for mut emulator in engines(COLS, ROWS) {
        emulator.feed(input);
        emulator.resize(10, ROWS);
        assert_eq!(
            emulator.all_text(),
            "abcdefghij\nklmnopqrst\nuvwxy\nshort\n$"
        );
        narrow.push(look(emulator.as_mut()));
        emulator.resize(30, ROWS);
        assert_eq!(emulator.all_text(), "abcdefghijklmnopqrstuvwxy\nshort\n$");
        narrow.push(look(emulator.as_mut()));
    }
    for pair in narrow.chunks(2).skip(1) {
        assert_same(&narrow[0], &pair[0], input);
        assert_same(&narrow[1], &pair[1], input);
    }
}

#[test]
fn broken_and_cut_off_sequences() {
    for input in [
        &b"a\x1b["[..],
        b"a\x1b[12;",
        b"a\x1b]0;never ended",
        b"a\x1bP1;2q data",
        b"a\x1b[1\x18b",
        b"a\x1b[3\x1b[31mb",
        b"a\x1b]8;;\x07b\x1b\\c",
        b"a\xe4\xb8b",
        b"a\xffb\x80c\xc0\xafd",
        b"a\x1b[?;;;hb\x1b[>0qc\x00d\x1b(0qx\x1b(Be\x1b)0\x0elk\x0fz",
    ] {
        agreed(input);
    }
}

#[test]
fn huge_parameters_neither_crash_nor_grow() {
    let huge = b"x\x1b[999999999;999999999H\x1b[65535@\x1b[65535P\x1b[65535X\x1b[65535L\
                 \x1b[65535M\x1b[65535S\x1b[65535T\x1b[65535A\x1b[65535B\x1b[65535C\x1b[65535D\
                 \x1b[65535;1r\x1b[99999999999999999999mz\x1b[38;5;99999mq";
    agreed(huge);
    agreed(format!("a\x1b[{}mb", "1;".repeat(10_000)).as_bytes());
    for mut emulator in engines(COLS, ROWS) {
        emulator.feed(b"\x1b]0;");
        emulator.feed(&vec![b't'; 1 << 20]);
        emulator.feed(b"\x07");
        assert!(emulator.title().len() <= 4096, "{}", emulator.title().len());
        for index in 0..20_000 {
            emulator.feed(
                format!("\x1b]8;;http://host/{index}\x07line {index}\x1b]8;;\x07\r\n").as_bytes(),
            );
        }
        // libghostty frees history by pages, so it keeps more than the limit, but not the input.
        assert!(
            emulator.scrollback_len() <= 5_000,
            "{} lines kept",
            emulator.scrollback_len()
        );
        assert!(emulator.all_text().ends_with("line 19999"));
    }
}

#[test]
fn the_screen_reads_as_it_is_drawn() {
    let palette = ResolvedTerminalPalette::default();
    for mut emulator in engines(COLS, ROWS) {
        emulator.feed("a中b  \r\n\x1b[8mpw\x1b[28m!\r\n".as_bytes());
        let text = emulator.snapshot(&palette, 1).screen_text();
        assert_eq!(text, "a中b\n  !\n\n\n\n");
    }
}

#[test]
fn composite_emoji_and_combining_marks_stay_in_single_cells() {
    let palette = ResolvedTerminalPalette::default();
    let sample = "e\u{0301} \u{1f44d}\u{1f3fd}\u{1f1e8}\u{1f1f3}\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}\u{200d}\u{1f466}!";
    for mut emulator in engines(COLS, ROWS) {
        emulator.feed(sample.as_bytes());
        let snap = emulator.snapshot(&palette, 1);
        assert_eq!(snap.screen_text().lines().next().unwrap_or(""), sample);
        assert_eq!(snap.grapheme_at(0), Some("e\u{0301}"));
        assert_eq!(snap.grapheme_at(2), Some("\u{1f44d}\u{1f3fd}"));
        assert_eq!(snap.grapheme_at(4), Some("\u{1f1e8}\u{1f1f3}"));
        assert_eq!(
            snap.grapheme_at(6),
            Some("\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}\u{200d}\u{1f466}")
        );
        assert_eq!(snap.cell(8, 0).expect("trailing !").ch, '!');
    }
}

#[test]
fn modes_and_tabs() {
    agreed(b"a\tb\t\tc\r\n\x1b[?25l\x1b7\x1b[5;5Hx\x1b8y\x1b[?25h");
    agreed(b"\x1b[5Gab\x1b[3d c\x1b[2E d\x1b[1F e");
}
