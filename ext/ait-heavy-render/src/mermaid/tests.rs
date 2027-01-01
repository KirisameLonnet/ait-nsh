use std::{
    collections::BTreeMap,
    fmt::Write as _,
    future::Future,
    pin::Pin,
    sync::{Arc, Condvar, Mutex},
    task::{Context, Poll, Wake, Waker},
};

use super::{
    CacheKey, ERR_CANCELLED, ERR_PARSE_ERROR, ERR_TOO_LARGE, MAX_EDGES, MAX_SOURCE_BYTES,
    MermaidCache, build_mermaid_theme, cancel, render_async, render_sync,
};
use crate::{MermaidOptions, MermaidSvg};

struct ParkWaker {
    ready: Mutex<bool>,
    cv: Condvar,
}

impl Wake for ParkWaker {
    fn wake(self: Arc<Self>) {
        if let Ok(mut ready) = self.ready.lock() {
            *ready = true;
            self.cv.notify_one();
        }
    }

    fn wake_by_ref(self: &Arc<Self>) {
        if let Ok(mut ready) = self.ready.lock() {
            *ready = true;
            self.cv.notify_one();
        }
    }
}

fn block_on<F: Future>(future: F) -> F::Output {
    let park = Arc::new(ParkWaker {
        ready: Mutex::new(false),
        cv: Condvar::new(),
    });
    let waker = Waker::from(Arc::clone(&park));
    let mut cx = Context::from_waker(&waker);
    let mut future = Box::pin(future);
    loop {
        match Pin::as_mut(&mut future).poll(&mut cx) {
            Poll::Ready(out) => return out,
            Poll::Pending => {
                if let Ok(mut ready) = park.ready.lock() {
                    while !*ready {
                        ready = park.cv.wait(ready).expect("condvar wait failed");
                    }
                    *ready = false;
                }
            }
        }
    }
}

fn dark_options() -> MermaidOptions {
    let mut colors = BTreeMap::new();
    colors.insert("background".to_owned(), "#0f172a".to_owned());
    colors.insert("foreground".to_owned(), "#f8fafc".to_owned());
    colors.insert("primary".to_owned(), "#38bdf8".to_owned());
    colors.insert("border".to_owned(), "#334155".to_owned());
    colors.insert("mutedForeground".to_owned(), "#94a3b8".to_owned());
    colors.insert("card".to_owned(), "#1e293b".to_owned());
    MermaidOptions {
        colors,
        font_family: Some("JetBrains Mono".to_owned()),
    }
}

fn light_options() -> MermaidOptions {
    let mut colors = BTreeMap::new();
    colors.insert("background".to_owned(), "#ffffff".to_owned());
    colors.insert("foreground".to_owned(), "#0f172a".to_owned());
    colors.insert("primary".to_owned(), "#2563eb".to_owned());
    colors.insert("border".to_owned(), "#cbd5e1".to_owned());
    colors.insert("mutedForeground".to_owned(), "#64748b".to_owned());
    colors.insert("card".to_owned(), "#f8fafc".to_owned());
    MermaidOptions {
        colors,
        font_family: None,
    }
}

#[test]
fn renders_flowchart_and_sequence_with_theme_and_dimensions() {
    let opts = dark_options();
    let flow =
        render_sync("flowchart LR\n  A[Client] --> B[Daemon]\n", &opts).expect("flowchart renders");
    assert!(flow.svg.contains("<svg"));
    assert!(flow.svg.contains("#0f172a"));
    assert!(flow.svg.contains("#f8fafc"));
    assert!(flow.svg.contains("JetBrains Mono"));
    assert!(flow.width > 10.0);
    assert!(flow.height > 10.0);

    let seq = render_sync(
        "sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: World\n",
        &light_options(),
    )
    .expect("sequence diagram renders");
    assert!(seq.svg.contains("<svg"));
    assert!(seq.svg.contains("#ffffff"));
    assert!(seq.width > 10.0);
    assert!(seq.height > 10.0);
}

#[test]
fn theme_injection_adapts_dark_vs_light_and_sanitizes_font() {
    let dark_theme = build_mermaid_theme(&dark_options());
    assert_eq!(dark_theme.background, "#0f172a");
    assert_eq!(dark_theme.text_color, "#f8fafc");
    assert_eq!(dark_theme.primary_color, "#1e293b");
    assert_eq!(dark_theme.primary_border_color, "#334155");
    assert_eq!(dark_theme.line_color, "#94a3b8");
    assert!(dark_theme.font_family.starts_with("JetBrains Mono,"));

    let mut malicious = light_options();
    malicious.font_family = Some("url(https://evil.example/font.woff2)</style>".to_owned());
    let safe_theme = build_mermaid_theme(&malicious);
    assert!(!safe_theme.font_family.contains("url("));
    assert!(!safe_theme.font_family.contains("</style>"));
}

#[test]
fn rejects_oversized_and_invalid_mermaid_sources_with_contract_codes() {
    let huge = "A --> B\n".repeat((MAX_SOURCE_BYTES / 8) + 8);
    let err = block_on(render_async(huge, dark_options())).expect_err("oversized must fail");
    assert_eq!(err.code(), Some(ERR_TOO_LARGE));

    let empty =
        block_on(render_async("   \n\t ".to_owned(), dark_options())).expect_err("empty must fail");
    assert_eq!(empty.code(), Some(ERR_PARSE_ERROR));

    let invalid = block_on(render_async(
        "not_a_diagram_keyword {{{{".to_owned(),
        dark_options(),
    ))
    .expect_err("invalid syntax must fail");
    assert_eq!(invalid.code(), Some(ERR_PARSE_ERROR));
}

#[test]
fn async_render_hits_cache_for_identical_source_and_options() {
    let src = "flowchart TD\n  CacheStart --> CacheEnd\n".to_owned();
    let opts = dark_options();
    let first = block_on(render_async(src.clone(), opts.clone())).expect("first render");
    let second = block_on(render_async(src, opts)).expect("cached render");
    assert_eq!(first, second);
}

#[test]
fn lru_cache_evicts_least_recently_used_entry() {
    let mut cache = MermaidCache::new(2);
    let opts = light_options();
    let k1 = CacheKey::new("flowchart LR\n A-->B".to_owned(), &opts);
    let k2 = CacheKey::new("flowchart LR\n C-->D".to_owned(), &opts);
    let k3 = CacheKey::new("flowchart LR\n E-->F".to_owned(), &opts);
    let svg = |tag: &str| MermaidSvg {
        svg: format!("<svg>{tag}</svg>"),
        width: 100.0,
        height: 50.0,
    };

    cache.insert(k1.clone(), svg("1"));
    cache.insert(k2.clone(), svg("2"));
    // Touch k1 so k2 becomes the least-recently-used key.
    assert_eq!(cache.get(&k1), Some(svg("1")));
    cache.insert(k3.clone(), svg("3"));

    assert_eq!(cache.len(), 2);
    assert!(cache.get(&k2).is_none());
    assert_eq!(cache.get(&k1), Some(svg("1")));
    assert_eq!(cache.get(&k3), Some(svg("3")));
    assert_eq!(cache.stats(), (3, 3));
}

#[test]
fn refuses_graphs_the_layout_cannot_finish_and_keeps_rendering() {
    let mut star = String::new();
    let mut nodes = String::new();
    for node in 0..1_500 {
        writeln!(star, "  a --> n{node}").expect("a string takes text");
        writeln!(nodes, "  n{node}").expect("a string takes text");
    }
    for body in [star, nodes] {
        let source = format!("flowchart TD\n{body}");
        assert!(source.len() <= MAX_SOURCE_BYTES, "{}", source.len());
        let err = block_on(render_async(source, dark_options())).expect_err("too complex");
        assert_eq!(err.code(), Some(ERR_TOO_LARGE), "{err:?}");
    }

    let long_label = format!("flowchart TD\n  a[{}]", "x".repeat(60 * 1024));
    assert!(block_on(render_async(long_label, dark_options())).is_ok());
    let messages: String = "  a->>b: hello\n".repeat(1_000);
    let sequence = block_on(render_async(
        format!("sequenceDiagram\n{messages}"),
        dark_options(),
    ));
    assert!(sequence.is_ok(), "{sequence:?}");
}

/// A connected graph of `edges` edges over half as many nodes, the same every run.
fn random_graph(edges: u64) -> String {
    let nodes = edges / 2;
    let mut source = String::from("flowchart TD\n");
    let mut x = 12_345_u64;
    for edge in 0..edges {
        x = x.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let (a, b) = if edge + 1 < nodes {
            ((x >> 33) % (edge + 1), edge + 1)
        } else {
            ((x >> 33) % nodes, (x >> 13) % nodes)
        };
        writeln!(source, "  n{a} --> n{b}").expect("a string takes text");
    }
    source
}

#[test]
fn takes_five_hundred_edges_and_no_more() {
    let over = random_graph(501);
    let err = block_on(render_async(over, dark_options())).expect_err("over the limit");
    assert_eq!(err.code(), Some(ERR_TOO_LARGE), "{err:?}");
    assert_eq!(MAX_EDGES, 500);
}

#[test]
fn a_cancelled_render_rejects_at_once_and_small_ones_pass_a_large_one() {
    let large = random_graph(200);
    let mut waiting = Box::pin(render_async(large.clone(), dark_options()));
    let mut cx = Context::from_waker(Waker::noop());
    assert!(waiting.as_mut().poll(&mut cx).is_pending());

    let small = "flowchart LR\n  cancel --> other".to_owned();
    assert!(block_on(render_async(small, dark_options())).is_ok());

    cancel(&large);
    let Poll::Ready(Err(err)) = waiting.as_mut().poll(&mut cx) else {
        panic!("a cancelled render is over");
    };
    assert_eq!(err.code(), Some(ERR_CANCELLED), "{err:?}");
}

#[test]
#[ignore = "measurement: cargo test -p ait-heavy-render measure -- --ignored --nocapture"]
fn measure_large_graphs() {
    for edges in [200, 500] {
        let start = std::time::Instant::now();
        let result = render_sync(&random_graph(edges), &dark_options());
        println!("{edges} edges: {:?} ok={}", start.elapsed(), result.is_ok());
    }
}
