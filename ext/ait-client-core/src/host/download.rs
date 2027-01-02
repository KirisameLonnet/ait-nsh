//! Streams single-use host download artifacts (such as timeline exports) to disk.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
#[cfg(not(target_arch = "wasm32"))]
use std::sync::atomic::Ordering;

use url::Url;

use super::route::Route;
use crate::bridge::Secret;
use crate::{CoreError, DownloadedArtifact, TransferProgress};

/// Maximum size of a timeline export artifact (matches protocol limit).
pub(crate) const TIMELINE_EXPORT_MAX_BYTES: u64 = 16 * 1024 * 1024;

#[cfg(not(target_arch = "wasm32"))]
const CHUNK_BYTES: usize = 64 * 1024;
#[cfg(not(target_arch = "wasm32"))]
const PROGRESS_STEP_BYTES: u64 = 16 * 1024;

/// What is needed to fetch one artifact from a host over HTTP.
pub(crate) struct ArtifactTarget {
    pub(crate) url: String,
    pub(crate) auth_header: Option<String>,
    pub(crate) file_name: String,
    pub(crate) expected_size: u64,
}

/// Builds the direct HTTP download URL and optional Authorization header for `route`.
pub(crate) fn artifact_target(
    route: &Route,
    secret: Option<&Secret>,
    token: &str,
    file_name: &str,
    expected_size: f64,
) -> Result<ArtifactTarget, CoreError> {
    let base = match route {
        Route::DirectTcp { tls, .. } => {
            format!(
                "{}://{}",
                if *tls { "https" } else { "http" },
                route.display()
            )
        }
        _ => {
            return Err(CoreError::unsupported(
                "Downloading exported timelines is only supported over direct HTTP connections.",
            ));
        }
    };
    let mut url = Url::parse(&format!("{base}/api/files/download"))
        .map_err(|_| CoreError::invalid_input("Invalid host download URL."))?;
    url.query_pairs_mut().append_pair("token", token);
    let auth_header = secret.map(|token| format!("Bearer {}", token.expose()));
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "positive and finite here, and the cast saturates"
    )]
    let expected_size = if expected_size.is_finite() && expected_size > 0.0 {
        expected_size.round() as u64
    } else {
        0
    };
    Ok(ArtifactTarget {
        url: url.into(),
        auth_header,
        file_name: sanitize_file_name(file_name),
        expected_size,
    })
}

/// Removes path separators and control characters so a server-supplied filename stays flat.
pub(crate) fn sanitize_file_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "export".to_owned();
    }
    let cleaned: String = trimmed
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            ch if ch.is_control() => '_',
            ch => ch,
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "export".to_owned()
    } else {
        cleaned
    }
}

/// The user's download folder: `XDG_DOWNLOAD_DIR`, then the localized entry of `user-dirs.dirs`,
/// then `Downloads` in the home folder.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn resolve_download_dir() -> std::path::PathBuf {
    use std::path::PathBuf;

    let var = |name: &str| {
        std::env::var_os(name)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
    };
    if let Some(dir) = var("XDG_DOWNLOAD_DIR") {
        return dir;
    }
    let Some(home) = var("HOME").or_else(|| var("USERPROFILE")) else {
        return std::env::temp_dir().join("ait-downloads");
    };
    let config = var("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config"));
    std::fs::read_to_string(config.join("user-dirs.dirs"))
        .ok()
        .and_then(|text| download_entry(&text, &home))
        .unwrap_or_else(|| home.join("Downloads"))
}

/// The `XDG_DOWNLOAD_DIR` entry of a `user-dirs.dirs` file: absolute, or relative to `$HOME`.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn download_entry(text: &str, home: &std::path::Path) -> Option<std::path::PathBuf> {
    let value = text
        .lines()
        .filter_map(|line| line.trim().strip_prefix("XDG_DOWNLOAD_DIR="))
        .next_back()?
        .trim()
        .trim_matches('"');
    if let Some(rest) = value.strip_prefix("$HOME/") {
        return Some(home.join(rest));
    }
    let path = std::path::PathBuf::from(value);
    path.is_absolute().then_some(path)
}

#[cfg(not(target_arch = "wasm32"))]
fn cancelled_err() -> CoreError {
    CoreError::new("core_cancelled", "Export cancelled.", false)
}

#[cfg(not(target_arch = "wasm32"))]
fn io_err(message: impl Into<String>) -> CoreError {
    CoreError::new("core_io", message, false)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn reserve_target_path(
    dir: &std::path::Path,
    file_name: &str,
) -> Result<std::path::PathBuf, CoreError> {
    std::fs::create_dir_all(dir).map_err(|_| io_err("Could not create the download directory."))?;
    let safe = sanitize_file_name(file_name);
    let candidate = dir.join(&safe);
    if !candidate.exists() {
        return Ok(candidate);
    }
    let (base, ext) = match safe.rfind('.') {
        Some(dot) if dot > 0 => (&safe[..dot], &safe[dot..]),
        _ => (safe.as_str(), ""),
    };
    for suffix in 1..10_000u32 {
        let next = dir.join(format!("{base} ({suffix}){ext}"));
        if !next.exists() {
            return Ok(next);
        }
    }
    Err(io_err("Could not pick a unique download file name."))
}

/// Downloads `target` to `dir`, reporting chunk progress and aborting promptly when `cancelled`.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn download_to_dir<F>(
    target: &ArtifactTarget,
    dir: &std::path::Path,
    cancelled: &Arc<AtomicBool>,
    mut on_progress: F,
) -> Result<DownloadedArtifact, CoreError>
where
    F: FnMut(TransferProgress),
{
    use std::io::Write;

    if cancelled.load(Ordering::Relaxed) {
        return Err(cancelled_err());
    }
    if target.expected_size > TIMELINE_EXPORT_MAX_BYTES {
        return Err(CoreError::invalid_input(
            "Export exceeds the 16 MiB limit. Nothing was truncated.",
        ));
    }

    let final_path = reserve_target_path(dir, &target.file_name)?;
    let part_path = final_path.with_extension(format!(
        "{}.part",
        final_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("dl")
    ));
    let cleanup_part = || {
        let _ = std::fs::remove_file(&part_path);
    };

    let result = (|| {
        let agent = build_agent(&target.url);
        let mut request = ureq::http::Request::builder()
            .method("GET")
            .uri(&target.url);
        if let Some(auth) = &target.auth_header {
            request = request.header("Authorization", auth);
        }
        let req = request
            .body(())
            .map_err(|_| io_err("Could not build the download request."))?;
        let mut response = agent.run(req).map_err(|_| {
            if cancelled.load(Ordering::Relaxed) {
                cancelled_err()
            } else {
                CoreError::offline("Could not download the exported timeline.")
            }
        })?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(io_err(format!("Download failed (HTTP {status}).")));
        }

        let mut file = std::fs::File::create(&part_path)
            .map_err(|_| io_err("Could not create the temporary download file."))?;
        let total = target.expected_size;
        let written = copy_body(
            response.body_mut().as_reader(),
            &mut file,
            total,
            cancelled,
            &mut on_progress,
        )?;

        if cancelled.load(Ordering::Relaxed) {
            return Err(cancelled_err());
        }
        if target.expected_size > 0 && written != target.expected_size {
            return Err(io_err("Downloaded file size did not match expected size."));
        }
        file.flush()
            .map_err(|_| io_err("Could not finish writing the downloaded file."))?;
        drop(file);
        std::fs::rename(&part_path, &final_path)
            .map_err(|_| io_err("Could not save the downloaded file."))?;
        on_progress(TransferProgress {
            done: byte_count(written),
            total: byte_count(total.max(written)),
        });
        Ok(DownloadedArtifact {
            path: final_path.to_string_lossy().into_owned(),
            size: byte_count(written),
        })
    })();

    if result.is_err() {
        cleanup_part();
    }
    result
}

/// Copies the response body to `file` in chunks and returns the number of bytes written.
#[cfg(not(target_arch = "wasm32"))]
fn copy_body<F>(
    mut reader: impl std::io::Read,
    file: &mut std::fs::File,
    total: u64,
    cancelled: &AtomicBool,
    on_progress: &mut F,
) -> Result<u64, CoreError>
where
    F: FnMut(TransferProgress),
{
    use std::io::Write;

    let mut buffer = vec![0u8; CHUNK_BYTES];
    let mut written: u64 = 0;
    let mut last_reported: u64 = 0;
    loop {
        if cancelled.load(Ordering::Relaxed) {
            return Err(cancelled_err());
        }
        let read = reader.read(&mut buffer).map_err(|_| {
            if cancelled.load(Ordering::Relaxed) {
                cancelled_err()
            } else {
                io_err("Interrupted while downloading the exported timeline.")
            }
        })?;
        if read == 0 {
            return Ok(written);
        }
        written = written.saturating_add(read as u64);
        if written > TIMELINE_EXPORT_MAX_BYTES {
            return Err(CoreError::invalid_input(
                "Export exceeds the 16 MiB limit. Nothing was truncated.",
            ));
        }
        file.write_all(&buffer[..read])
            .map_err(|_| io_err("Could not write the downloaded file."))?;
        if written.saturating_sub(last_reported) >= PROGRESS_STEP_BYTES {
            last_reported = written;
            on_progress(TransferProgress {
                done: byte_count(written),
                total: byte_count(total.max(written)),
            });
        }
    }
}

/// A byte count as the UI receives it.
#[cfg(not(target_arch = "wasm32"))]
#[expect(
    clippy::cast_precision_loss,
    reason = "the 16 MiB limit keeps counts far below 2^53"
)]
fn byte_count(bytes: u64) -> f64 {
    bytes as f64
}

#[cfg(not(target_arch = "wasm32"))]
fn build_agent(url: &str) -> ureq::Agent {
    let builder = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(120)))
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false);
    let builder = if url.starts_with("http:") {
        builder.proxy(None)
    } else {
        builder
    };
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    let builder = builder.tls_config(
        ureq::tls::TlsConfig::builder()
            .root_certs(ureq::tls::RootCerts::PlatformVerifier)
            .build(),
    );
    builder.build().into()
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn download_to_dir<F>(
    _target: &ArtifactTarget,
    _dir: &std::path::Path,
    _cancelled: &Arc<AtomicBool>,
    _on_progress: F,
) -> Result<DownloadedArtifact, CoreError>
where
    F: FnMut(TransferProgress),
{
    Err(CoreError::unsupported(
        "Saving downloaded exports directly is not supported on web.",
    ))
}

#[cfg(test)]
mod tests;
