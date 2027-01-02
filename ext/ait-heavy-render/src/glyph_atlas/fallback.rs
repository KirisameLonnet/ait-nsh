//! Asynchronous system font fallback for characters the terminal's monospace font lacks
//! (CJK, emoji, symbols), with negative caching so missing codepoints are never re-queried.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, OnceLock, PoisonError, mpsc},
};

use nsh_gpu::GpuWaker;

/// Maximum number of background system font lookups across the process lifetime.
const MAX_LOOKUPS: usize = 512;
/// Maximum number of negative-cached missing `(char, prefer_emoji)` entries.
const MAX_NEGATIVE_CACHE: usize = 4096;
/// Maximum queued wakers waiting for a background fallback load to finish.
const MAX_PENDING_WAKERS: usize = 1024;

/// Result of querying a fallback system font face without blocking the render thread.
pub(super) enum FallbackLookup {
    /// A loaded system face containing the requested character.
    Found(Face),
    /// Lookup is running on the background worker thread; caller must not cache a replacement
    /// glyph and will be woken when loading finishes.
    Pending,
    /// No installed font provides the character (cached), or the lookup budget was exhausted.
    Missing,
}

/// One loaded face of a system font file.
#[derive(Clone)]
pub(super) struct Face {
    index: usize,
    is_emoji: bool,
    data: Arc<[u8]>,
}

impl Face {
    fn load(path: &Path, index: usize) -> Option<Self> {
        let data: Arc<[u8]> = std::fs::read(path).ok()?.into();
        let font = swash::FontRef::from_index(&data, index)?;
        let is_emoji =
            font.color_strikes().next().is_some() || font.color_palettes().next().is_some();
        Some(Self {
            index,
            is_emoji,
            data,
        })
    }

    /// The face, ready to shape and scale.
    pub(super) fn font(&self) -> Option<swash::FontRef<'_>> {
        swash::FontRef::from_index(&self.data, self.index)
    }

    /// Whether this face has a nominal glyph for `ch`.
    pub(super) fn has(&self, ch: char) -> bool {
        self.font().is_some_and(|font| font.charmap().map(ch) != 0)
    }

    /// Whether this face carries color emoji tables (strikes or color palettes).
    #[cfg(test)]
    pub(super) fn is_emoji(&self) -> bool {
        self.is_emoji
    }
}

/// Nerd Font symbols, as prompts and terminal programs draw them. Systems resolve no font for
/// these private codepoints (macOS never does), so the terminal brings its own, as kitty does.
static SYMBOLS: &[u8] = include_bytes!("../../fonts/SymbolsNerdFontMono-Regular.ttf");

/// Bundled MIT-licensed `SymbolsNerdFontMono-Regular.ttf` face used whenever no installed system
/// symbol font provides a requested Nerd Font / Powerline / prompt symbol.
pub(super) fn bundled_symbol_face() -> &'static Face {
    static FACE: OnceLock<Face> = OnceLock::new();
    FACE.get_or_init(|| Face {
        index: 0,
        is_emoji: false,
        data: SYMBOLS.into(),
    })
}

/// Priority rank for a system symbol / Nerd Font / Powerline font file (lower is preferred).
fn symbol_font_priority(path: &Path) -> Option<u8> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(ext.as_str(), "ttf" | "otf" | "ttc") {
        return None;
    }
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    // Skip bold/italic variants when looking for upright fallback symbols.
    let styled = name.contains("bold") || name.contains("italic") || name.contains("oblique");
    let base = if name.contains("symbolsnerd") || name.contains("nerd-font-symbols") {
        0
    } else if name.contains("nerdfont") || name.contains("nerd font") || name.contains("powerline") {
        2
    } else if name.contains("symbol") || name.contains("dingbat") || name.contains("segmdl2") {
        4
    } else {
        return None;
    };
    Some(base + u8::from(styled))
}

fn collect_symbol_fonts_in_dir(dir: &Path, depth: u8, out: &mut Vec<(u8, PathBuf)>) {
    if depth == 0 || out.len() >= 64 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= 64 {
            break;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_symbol_fonts_in_dir(&path, depth - 1, out);
        } else if let Some(rank) = symbol_font_priority(&path) {
            out.push((rank, path));
        }
    }
}

/// Lists installed symbol, Nerd Font, and Powerline font files on the current system, sorted by
/// preference so dedicated symbol faces are tried before general fonts.
pub(super) fn system_symbol_fonts() -> &'static [PathBuf] {
    static FONTS: OnceLock<Vec<PathBuf>> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Ok(home) = std::env::var("HOME") {
            let home_path = PathBuf::from(home);
            #[cfg(target_os = "macos")]
            dirs.push(home_path.join("Library/Fonts"));
            #[cfg(target_os = "linux")]
            {
                dirs.push(home_path.join(".local/share/fonts"));
                dirs.push(home_path.join(".fonts"));
            }
        }
        #[cfg(target_os = "macos")]
        {
            dirs.push(PathBuf::from("/Library/Fonts"));
            dirs.push(PathBuf::from("/System/Library/Fonts"));
            dirs.push(PathBuf::from("/System/Library/Fonts/Supplemental"));
        }
        #[cfg(target_os = "linux")]
        {
            dirs.push(PathBuf::from("/usr/local/share/fonts"));
            dirs.push(PathBuf::from("/usr/share/fonts"));
        }
        #[cfg(target_os = "windows")]
        {
            if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
                dirs.push(PathBuf::from(local_app).join("Microsoft\\Windows\\Fonts"));
            }
            dirs.push(PathBuf::from("C:\\Windows\\Fonts"));
        }

        let mut ranked: Vec<(u8, PathBuf)> = Vec::new();
        for dir in dirs {
            collect_symbol_fonts_in_dir(&dir, 4, &mut ranked);
        }
        ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let mut seen = HashSet::new();
        ranked
            .into_iter()
            .filter_map(|(_, path)| seen.insert(path.clone()).then_some(path))
            .collect()
    })
}

/// Up to a few installed system symbol / Nerd Font faces loaded once for immediate fallback.
fn loaded_system_symbol_faces() -> &'static [Face] {
    static FACES: OnceLock<Vec<Face>> = OnceLock::new();
    FACES.get_or_init(|| {
        let mut faces = Vec::new();
        for path in system_symbol_fonts() {
            if faces.len() >= 4 {
                break;
            }
            if let Some(face) = Face::load(path, 0)
                && !face.is_emoji
            {
                faces.push(face);
            }
        }
        faces
    })
}

fn is_prompt_symbol_codepoint(ch: char) -> bool {
    matches!(
        ch,
        '\u{e000}'..='\u{f8ff}'
            | '\u{f0000}'..='\u{ffffd}'
            | '\u{23fb}'..='\u{23fe}'
            | '\u{2630}'
            | '\u{2665}'
            | '\u{26a1}'
            | '\u{276c}'..='\u{2771}'
            | '\u{2b58}'
    )
}

/// Resolves a Nerd Font, Powerline, or prompt symbol from installed system symbol fonts first,
/// automatically falling back to the bundled `SymbolsNerdFontMono-Regular.ttf` when no installed
/// system symbol font provides `ch`.
fn symbol_face(ch: char) -> Option<Face> {
    let bundled = bundled_symbol_face();
    if !is_prompt_symbol_codepoint(ch) && !bundled.has(ch) {
        return None;
    }
    if let Some(face) = loaded_system_symbol_faces().iter().find(|face| face.has(ch)) {
        return Some(face.clone());
    }
    bundled.has(ch).then(|| bundled.clone())
}

/// What a font file that did not help covers, kept instead of its many megabytes.
struct Coverage {
    /// Inclusive, sorted codepoint ranges.
    ranges: Vec<(u32, u32)>,
}

impl Coverage {
    fn of(face: &Face) -> Self {
        let mut codepoints = Vec::new();
        if let Some(font) = face.font() {
            font.charmap().enumerate(|codepoint, glyph| {
                if glyph != 0 {
                    codepoints.push(codepoint);
                }
            });
        }
        codepoints.sort_unstable();
        let mut ranges: Vec<(u32, u32)> = Vec::new();
        for codepoint in codepoints {
            match ranges.last_mut() {
                Some((_, last)) if codepoint <= last.saturating_add(1) => *last = codepoint,
                _ => ranges.push((codepoint, codepoint)),
            }
        }
        Self { ranges }
    }

    fn has(&self, ch: char) -> bool {
        let codepoint = u32::from(ch);
        let after = self
            .ranges
            .partition_point(|&(first, _)| first <= codepoint);
        after > 0 && codepoint <= self.ranges[after - 1].1
    }
}

/// Shared state for fallback faces loaded across all terminal instances.
struct FallbackState {
    faces: Vec<Face>,
    loaded_files: HashSet<(PathBuf, usize)>,
    /// Files read for a character they lack.
    unhelpful: HashMap<(PathBuf, usize), Coverage>,
    missing: HashSet<(char, bool)>,
    pending: HashSet<(char, bool)>,
    wakers: Vec<GpuWaker>,
    lookups: usize,
}

impl FallbackState {
    fn new() -> Self {
        Self {
            faces: Vec::new(),
            loaded_files: HashSet::new(),
            unhelpful: HashMap::new(),
            missing: HashSet::new(),
            pending: HashSet::new(),
            wakers: Vec::new(),
            lookups: 0,
        }
    }

    fn find_loaded(&self, ch: char, prefer_emoji: bool) -> Option<Face> {
        if prefer_emoji {
            if let Some(face) = self.faces.iter().find(|face| face.is_emoji && face.has(ch)) {
                return Some(face.clone());
            }
            // If an emoji face was already confirmed absent for `ch`, fall back to any loaded
            // monochrome face that covers `ch` rather than looping forever.
            if self.missing.contains(&(ch, true)) {
                return self.faces.iter().find(|face| face.has(ch)).cloned();
            }
            return None;
        }
        // Prefer monochrome faces for text-presentation characters, falling back to any face.
        self.faces
            .iter()
            .find(|face| !face.is_emoji && face.has(ch))
            .or_else(|| self.faces.iter().find(|face| face.has(ch)))
            .cloned()
    }
}

static STATE: OnceLock<(Mutex<FallbackState>, Condvar)> = OnceLock::new();
static WORKER: OnceLock<Option<mpsc::Sender<(char, bool)>>> = OnceLock::new();

fn shared_state() -> &'static (Mutex<FallbackState>, Condvar) {
    STATE.get_or_init(|| (Mutex::new(FallbackState::new()), Condvar::new()))
}

fn worker_sender() -> Option<&'static mpsc::Sender<(char, bool)>> {
    WORKER
        .get_or_init(|| {
            let (tx, rx) = mpsc::channel::<(char, bool)>();
            let spawned = std::thread::Builder::new()
                .name("ait-font-fallback".to_owned())
                .spawn(move || {
                    while let Ok((ch, prefer_emoji)) = rx.recv() {
                        process_lookup(ch, prefer_emoji);
                    }
                });
            spawned.ok().map(|_| tx)
        })
        .as_ref()
}

/// Non-blocking lookup of a system fallback face for `ch`.
///
/// If no loaded face covers `ch` and it is not negatively cached, dispatches a background lookup
/// and returns [`FallbackLookup::Pending`]. When loading finishes, `waker` is triggered so the
/// renderer draws a fresh frame with the real glyph.
pub(super) fn lookup(ch: char, prefer_emoji: bool, waker: Option<&GpuWaker>) -> FallbackLookup {
    // Before any system face: others put their own glyphs at the same private codepoints.
    if let Some(face) = symbol_face(ch) {
        return FallbackLookup::Found(face);
    }

    let (mutex, _) = shared_state();
    let mut state = mutex.lock().unwrap_or_else(PoisonError::into_inner);

    if let Some(face) = state.find_loaded(ch, prefer_emoji) {
        return FallbackLookup::Found(face);
    }

    let key = (ch, prefer_emoji);
    if state.missing.contains(&key) {
        return FallbackLookup::Missing;
    }

    if state.pending.contains(&key) {
        if let Some(w) = waker
            && state.wakers.len() < MAX_PENDING_WAKERS
        {
            state.wakers.push(w.clone());
        }
        return FallbackLookup::Pending;
    }

    if state.lookups >= MAX_LOOKUPS {
        return FallbackLookup::Missing;
    }

    let Some(tx) = worker_sender() else {
        return FallbackLookup::Missing;
    };

    state.lookups += 1;
    state.pending.insert(key);
    if let Some(w) = waker
        && state.wakers.len() < MAX_PENDING_WAKERS
    {
        state.wakers.push(w.clone());
    }
    drop(state);

    if tx.send(key).is_err() {
        let mut state = mutex.lock().unwrap_or_else(PoisonError::into_inner);
        state.pending.remove(&key);
        return FallbackLookup::Missing;
    }

    FallbackLookup::Pending
}

/// Whether `ch` defaults to color emoji presentation (Unicode `Emoji_Presentation=Yes` or
/// regional indicator).
#[must_use]
pub(super) fn prefers_emoji_font(ch: char) -> bool {
    matches!(
        ch,
        '\u{1f1e6}'..='\u{1f1ff}'
            | '\u{1f300}'..='\u{1f64f}'
            | '\u{1f680}'..='\u{1f6ff}'
            | '\u{1f900}'..='\u{1f9ff}'
            | '\u{1fa70}'..='\u{1faff}'
            | '\u{231a}'..='\u{231b}'
            | '\u{23e9}'..='\u{23f3}'
            | '\u{23f8}'..='\u{23fa}'
            | '\u{2b50}'
            | '\u{2b55}'
    )
}

/// Runs off the render thread to locate and load a fallback font file for `(ch, prefer_emoji)`.
fn process_lookup(ch: char, prefer_emoji: bool) {
    let (mutex, idle_cv) = shared_state();

    // Fast path: an earlier queued request may have already loaded a face covering `ch`.
    let already_loaded = {
        let state = mutex.lock().unwrap_or_else(PoisonError::into_inner);
        state.find_loaded(ch, prefer_emoji).is_some()
    };

    if !already_loaded {
        let candidate_list = candidates(ch, prefer_emoji);
        for (path, index) in candidate_list {
            let file_key = (path.clone(), index);
            let skip = {
                let state = mutex.lock().unwrap_or_else(PoisonError::into_inner);
                state.loaded_files.contains(&file_key)
                    || state
                        .unhelpful
                        .get(&file_key)
                        .is_some_and(|coverage| !coverage.has(ch))
            };
            if skip {
                continue;
            }
            let Some(face) = Face::load(&path, index) else {
                continue;
            };
            // A plain face that has an emoji still stands in for it when no emoji face does.
            let covers = face.has(ch);
            let matched = covers && (!prefer_emoji || face.is_emoji);
            let coverage = (!covers).then(|| Coverage::of(&face));
            let mut state = mutex.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(coverage) = coverage {
                state.unhelpful.insert(file_key, coverage);
            } else {
                state.unhelpful.remove(&file_key);
                if state.loaded_files.insert(file_key) {
                    state.faces.push(face);
                }
            }
            drop(state);
            if matched {
                break;
            }
        }
    }

    let wakers_to_notify = {
        let mut state = mutex.lock().unwrap_or_else(PoisonError::into_inner);
        state.pending.remove(&(ch, prefer_emoji));

        let has_emoji = state.faces.iter().any(|face| face.is_emoji && face.has(ch));
        let has_any = state.faces.iter().any(|face| face.has(ch));

        if prefer_emoji && !has_emoji && state.missing.len() < MAX_NEGATIVE_CACHE {
            state.missing.insert((ch, true));
        }
        if !has_any && state.missing.len() < MAX_NEGATIVE_CACHE {
            state.missing.insert((ch, false));
        }

        if state.pending.is_empty() {
            idle_cv.notify_all();
        }
        std::mem::take(&mut state.wakers)
    };

    for waker in wakers_to_notify {
        waker.wake();
    }
}

/// Blocks until all queued background font lookups have finished (test synchronization only).
#[cfg(test)]
pub(super) fn wait_for_idle() {
    let (mutex, idle_cv) = shared_state();
    let mut state = mutex.lock().unwrap_or_else(PoisonError::into_inner);
    while !state.pending.is_empty() {
        state = idle_cv.wait(state).unwrap_or_else(PoisonError::into_inner);
    }
}

/// Number of background system lookups dispatched so far (test inspection only).
#[cfg(test)]
pub(super) fn lookup_count() -> usize {
    let (mutex, _) = shared_state();
    mutex.lock().unwrap_or_else(PoisonError::into_inner).lookups
}

/// Queries fontconfig for `ch`, preferring the `emoji` family when requested and also checking
/// unconstrained system symbol fonts when no monospace font carries `ch`.
#[cfg(target_os = "linux")]
fn candidates(ch: char, prefer_emoji: bool) -> Vec<(PathBuf, usize)> {
    let mut out = Vec::new();
    let families: &[&str] = if prefer_emoji {
        &["emoji", "monospace", ""]
    } else {
        &["monospace", ""]
    };
    for family in families {
        let pattern = if family.is_empty() {
            format!(":charset={:x}", u32::from(ch))
        } else {
            format!("{family}:charset={:x}", u32::from(ch))
        };
        if let Some(found) = std::process::Command::new("fc-match")
            .args(["--format", "%{index}\n%{file}", &pattern])
            .output()
            .ok()
            .and_then(|output| parse_match(&String::from_utf8_lossy(&output.stdout)))
            && !out.contains(&found)
        {
            out.push(found);
        }
    }
    for path in system_symbol_fonts() {
        let entry = (path.clone(), 0);
        if !out.contains(&entry) {
            out.push(entry);
        }
    }
    out
}

/// Reads fontconfig's `index`, newline, `file`.
#[cfg(any(target_os = "linux", test))]
fn parse_match(output: &str) -> Option<(PathBuf, usize)> {
    let (index, file) = output.split_once('\n')?;
    // The upper half of the index names an instance of a variable font.
    let index = index.parse::<usize>().ok()? & 0xffff;
    (!file.is_empty()).then(|| (PathBuf::from(file), index))
}

/// The system's CJK, symbol and emoji fonts on non-Linux native platforms.
#[cfg(not(target_os = "linux"))]
fn candidates(_ch: char, prefer_emoji: bool) -> Vec<(PathBuf, usize)> {
    const EMOJI_FILES: &[&str] = &[
        "/System/Library/Fonts/Apple Color Emoji.ttc",
        "C:\\Windows\\Fonts\\seguiemj.ttf",
        "/system/fonts/NotoColorEmoji.ttf",
    ];
    const TEXT_FILES: &[&str] = &[
        // macOS
        "/System/Library/Fonts/Apple Symbols.ttf",
        "/System/Library/Fonts/ZapfDingbats.ttf",
        "/System/Library/Fonts/Menlo.ttc",
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/AppleSDGothicNeo.ttc",
        // Windows
        "C:\\Windows\\Fonts\\seguisym.ttf",
        "C:\\Windows\\Fonts\\segmdl2.ttf",
        "C:\\Windows\\Fonts\\msyh.ttc",
        "C:\\Windows\\Fonts\\msgothic.ttc",
        "C:\\Windows\\Fonts\\malgun.ttf",
        // Android
        "/system/fonts/NotoSansCJK-Regular.ttc",
        "/system/fonts/NotoSansSymbols-Regular-Subsetted.ttf",
    ];
    let mut out: Vec<(PathBuf, usize)> = Vec::new();
    let mut push_unique = |path: PathBuf| {
        let entry = (path, 0);
        if !out.contains(&entry) {
            out.push(entry);
        }
    };
    if prefer_emoji {
        for file in EMOJI_FILES {
            push_unique(PathBuf::from(file));
        }
        for path in system_symbol_fonts() {
            push_unique(path.clone());
        }
        for file in TEXT_FILES {
            push_unique(PathBuf::from(file));
        }
    } else {
        for path in system_symbol_fonts() {
            push_unique(path.clone());
        }
        for file in TEXT_FILES {
            push_unique(PathBuf::from(file));
        }
        for file in EMOJI_FILES {
            push_unique(PathBuf::from(file));
        }
    }
    out
}

#[cfg(test)]
mod tests;
