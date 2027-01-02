//! Faces for the characters the terminal's monospace font lacks: CJK, emoji, symbols.

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
};

/// The most characters asked of the system, so that output full of unknown ones cannot keep the
/// render thread looking.
const MAX_LOOKUPS: usize = 256;

/// One face of a font file.
#[derive(Clone)]
pub(super) struct Face {
    path: PathBuf,
    index: usize,
    data: Arc<[u8]>,
}

impl Face {
    fn load(path: &Path, index: usize) -> Option<Self> {
        let data: Arc<[u8]> = std::fs::read(path).ok()?.into();
        swash::FontRef::from_index(&data, index)?;
        Some(Self {
            path: path.to_owned(),
            index,
            data,
        })
    }

    /// The face, ready to scale.
    pub(super) fn font(&self) -> Option<swash::FontRef<'_>> {
        swash::FontRef::from_index(&self.data, self.index)
    }

    fn has(&self, ch: char) -> bool {
        self.font().is_some_and(|font| font.charmap().map(ch) != 0)
    }
}

/// The faces read so far, shared by all terminals.
struct Loaded {
    faces: Vec<Face>,
    lookups: usize,
}

static LOADED: Mutex<Loaded> = Mutex::new(Loaded {
    faces: Vec::new(),
    lookups: 0,
});

/// A system face with a glyph for `ch`, or `None` when no font found has one.
pub(super) fn face_for(ch: char) -> Option<Face> {
    let mut loaded = LOADED.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(face) = loaded.faces.iter().find(|face| face.has(ch)) {
        return Some(face.clone());
    }
    if loaded.lookups >= MAX_LOOKUPS {
        return None;
    }
    loaded.lookups += 1;
    for (path, index) in candidates(ch) {
        if loaded
            .faces
            .iter()
            .any(|face| face.path == path && face.index == index)
        {
            continue;
        }
        let Some(face) = Face::load(&path, index) else {
            continue;
        };
        loaded.faces.push(face.clone());
        if face.has(ch) {
            return Some(face);
        }
    }
    None
}

/// Where fontconfig says `ch` is.
#[cfg(target_os = "linux")]
fn candidates(ch: char) -> Vec<(PathBuf, usize)> {
    let pattern = format!("monospace:charset={:x}", u32::from(ch));
    std::process::Command::new("fc-match")
        .args(["--format", "%{index}\n%{file}", &pattern])
        .output()
        .ok()
        .and_then(|output| parse_match(&String::from_utf8_lossy(&output.stdout)))
        .into_iter()
        .collect()
}

/// Reads fontconfig's `index`, newline, `file`.
#[cfg(any(target_os = "linux", test))]
fn parse_match(output: &str) -> Option<(PathBuf, usize)> {
    let (index, file) = output.split_once('\n')?;
    // The upper half of the index names an instance of a variable font.
    let index = index.parse::<usize>().ok()? & 0xffff;
    (!file.is_empty()).then(|| (PathBuf::from(file), index))
}

/// The system's CJK, symbol and emoji fonts.
#[cfg(not(target_os = "linux"))]
fn candidates(_ch: char) -> Vec<(PathBuf, usize)> {
    const FILES: &[&str] = &[
        // macOS
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/AppleSDGothicNeo.ttc",
        "/System/Library/Fonts/Apple Symbols.ttf",
        "/System/Library/Fonts/Apple Color Emoji.ttc",
        // Windows
        "C:\\Windows\\Fonts\\msyh.ttc",
        "C:\\Windows\\Fonts\\msgothic.ttc",
        "C:\\Windows\\Fonts\\malgun.ttf",
        "C:\\Windows\\Fonts\\seguisym.ttf",
        "C:\\Windows\\Fonts\\seguiemj.ttf",
        // Android
        "/system/fonts/NotoSansCJK-Regular.ttc",
        "/system/fonts/NotoSansSymbols-Regular-Subsetted.ttf",
        "/system/fonts/NotoColorEmoji.ttf",
    ];
    FILES.iter().map(|file| (PathBuf::from(file), 0)).collect()
}

#[cfg(test)]
mod tests;
