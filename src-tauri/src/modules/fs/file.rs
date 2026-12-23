use std::path::Path;
use std::time::UNIX_EPOCH;
use std::{
    fs,
    io::{self, Read, Write},
};

use super::blocking;

use serde::Serialize;
use tauri::Emitter;
use tempfile::NamedTempFile;

use crate::modules::workspace::{resolve_path, WorkspaceEnv};

const MAX_READ_BYTES: u64 = 10 * 1024 * 1024; // 10 MB
/// Ceiling for explicit "open anyway"; mirrored as FORCE_READ_LIMIT in useDocument.ts.
const FORCE_MAX_READ_BYTES: u64 = 50 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8 * 1024;

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ReadResult {
    Text {
        content: String,
        size: u64,
        mtime: u64,
    },
    Binary {
        size: u64,
    },
    /// File exceeds MAX_READ_BYTES. UI decides whether to offer "open anyway".
    TooLarge {
        size: u64,
        limit: u64,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StatKind {
    File,
    Dir,
    Symlink,
}

#[derive(Serialize)]
pub struct FileStat {
    pub size: u64,
    pub mtime: u64,
    pub kind: StatKind,
}

fn mtime_millis(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn fs_read_file(
    path: String,
    workspace: Option<WorkspaceEnv>,
    force: Option<bool>,
) -> Result<ReadResult, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    blocking(move || read_file_sync(&resolve_path(&path, &workspace), force.unwrap_or(false))).await
}

fn read_file_sync(p: &Path, force: bool) -> Result<ReadResult, String> {
    let read = || -> io::Result<ReadResult> {
        let file = fs::File::open(p)?;
        let meta = file.metadata()?;
        let limit = if force {
            FORCE_MAX_READ_BYTES
        } else {
            MAX_READ_BYTES
        };
        read_content(file, meta.len(), limit, mtime_millis(&meta))
    };
    read().map_err(|e| {
        log::debug!("fs_read_file({}) failed: {e}", p.display());
        e.to_string()
    })
}

fn read_content(mut input: impl Read, size: u64, limit: u64, mtime: u64) -> io::Result<ReadResult> {
    if size > limit {
        return Ok(ReadResult::TooLarge { size, limit });
    }

    // Inspect a bounded prefix before allocating a full file buffer. A UTF-8
    // code point split across the boundary has no error_len and needs the tail.
    let prefix_len = (BINARY_SNIFF_BYTES as u64).min(limit + 1);
    let mut bytes = Vec::with_capacity(size.min(prefix_len) as usize + 1);
    input.by_ref().take(prefix_len).read_to_end(&mut bytes)?;
    if bytes.contains(&0)
        || (bytes.len() == BINARY_SNIFF_BYTES
            && std::str::from_utf8(&bytes).is_err_and(|e| e.error_len().is_some()))
    {
        return Ok(ReadResult::Binary { size });
    }

    if bytes.len() as u64 == prefix_len {
        // A writer can grow the file between stat and read. Consume at most
        // one extra byte to distinguish exactly-at-limit from oversized.
        bytes.reserve_exact((size as usize + 1).saturating_sub(bytes.len()));
        input.take(limit + 1 - prefix_len).read_to_end(&mut bytes)?;
    }
    let size = bytes.len() as u64;
    if size > limit {
        return Ok(ReadResult::TooLarge { size, limit });
    }
    match String::from_utf8(bytes) {
        Ok(content) => Ok(ReadResult::Text {
            content,
            size,
            mtime,
        }),
        Err(_) => Ok(ReadResult::Binary { size }),
    }
}

#[derive(Serialize, Clone)]
struct FileWrittenEvent {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
}

/// Atomic write via O_EXCL tempfile in the target's parent, then rename.
/// The random suffix is what blocks pre-staged symlink attacks.
fn write_atomic(target: &Path, content: &[u8]) -> std::io::Result<()> {
    let parent = target.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has no parent")
    })?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.as_file_mut().write_all(content)?;
    tmp.as_file_mut().sync_all()?;
    tmp.persist(target).map_err(|e| e.error)?;
    Ok(())
}

/// Returns the new mtime so the editor can track disk state for conflict
/// detection without a follow-up stat.
#[tauri::command]
pub async fn fs_write_file(
    path: String,
    content: String,
    workspace: Option<WorkspaceEnv>,
    source: Option<String>,
    app: tauri::AppHandle,
) -> Result<u64, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let target = resolve_path(&path, &workspace);
    let mtime = blocking(move || {
        let original_permissions = fs::metadata(&target).ok().map(|m| m.permissions());
        write_atomic(&target, content.as_bytes()).map_err(|e| {
            log::warn!("fs_write_file({}) failed: {e}", target.display());
            e.to_string()
        })?;

        if let Some(perms) = original_permissions {
            let _ = fs::set_permissions(&target, perms);
        }
        Ok(fs::metadata(&target).map(|m| mtime_millis(&m)).unwrap_or(0))
    })
    .await?;
    let _ = app.emit("fs:file-written", FileWrittenEvent { path, source });

    Ok(mtime)
}

#[tauri::command]
pub async fn fs_canonicalize(
    path: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<String, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let p = resolve_path(&path, &workspace);
    blocking(move || {
        fs::canonicalize(p)
            .map(super::to_canon)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn fs_stat(path: String, workspace: Option<WorkspaceEnv>) -> Result<FileStat, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let p = resolve_path(&path, &workspace);
    blocking(move || stat_sync(&p).map_err(|e| e.to_string())).await
}

fn stat_sync(p: &Path) -> io::Result<FileStat> {
    let mut meta = fs::symlink_metadata(p)?;
    let kind = if meta.is_symlink() {
        // Report the link type but preserve the target's size and mtime.
        meta = fs::metadata(p)?;
        StatKind::Symlink
    } else if meta.is_dir() {
        StatKind::Dir
    } else {
        StatKind::File
    };
    Ok(FileStat {
        size: meta.len(),
        mtime: mtime_millis(&meta),
        kind,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_file_classifies_utf8_as_text() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.txt");
        std::fs::write(&f, b"hello world").unwrap();
        match read_file_sync(&f, false).unwrap() {
            ReadResult::Text {
                content,
                size,
                mtime,
            } => {
                assert_eq!(content, "hello world");
                assert_eq!(size, 11);
                assert!(mtime > 0);
            }
            _ => panic!("expected text"),
        }
    }

    #[test]
    fn read_file_detects_binary_via_null_byte() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.bin");
        std::fs::write(&f, b"PNG\0\x89image").unwrap();
        assert!(matches!(
            read_file_sync(&f, false).unwrap(),
            ReadResult::Binary { .. }
        ));
    }

    #[test]
    fn read_file_detects_binary_via_invalid_utf8() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.bin");
        // Invalid UTF-8 with no null byte: must still classify as binary.
        std::fs::write(&f, [0xff, 0xfe, 0xfd, 0xfc]).unwrap();
        assert!(matches!(
            read_file_sync(&f, false).unwrap(),
            ReadResult::Binary { .. }
        ));
    }

    #[test]
    fn force_lifts_the_default_size_limit() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("big.txt");
        std::fs::write(&f, vec![b'a'; (MAX_READ_BYTES + 1) as usize]).unwrap();
        assert!(matches!(
            read_file_sync(&f, false).unwrap(),
            ReadResult::TooLarge { .. }
        ));
        assert!(matches!(
            read_file_sync(&f, true).unwrap(),
            ReadResult::Text { .. }
        ));
    }

    #[test]
    fn binary_prefix_does_not_read_the_rest_of_the_file() {
        for first in [0, 0xff] {
            let mut data = vec![b'x'; BINARY_SNIFF_BYTES * 3];
            data[0] = first;
            let len = data.len() as u64;
            let mut reader = io::Cursor::new(data);
            assert!(
                matches!(read_content(&mut reader, len, MAX_READ_BYTES, 0).unwrap(),
                ReadResult::Binary { size } if size == len)
            );
            assert_eq!(reader.position(), BINARY_SNIFF_BYTES as u64);
        }
    }

    #[test]
    fn utf8_spanning_the_sniff_boundary_is_preserved() {
        let content = format!("{}公式", "a".repeat(BINARY_SNIFF_BYTES - 1));
        let len = content.len() as u64;
        assert!(
            matches!(read_content(content.as_bytes(), len, len, 9).unwrap(),
            ReadResult::Text { content: text, size, mtime: 9 } if text == content && size == len)
        );
    }

    #[test]
    fn caps_reads_when_the_file_grows_after_stat() {
        let mut reader = io::repeat(b'a');
        let limit = MAX_READ_BYTES / 100;
        assert!(matches!(read_content(&mut reader, 0, limit, 0).unwrap(),
            ReadResult::TooLarge { size, limit: cap } if size == limit + 1 && cap == limit));
    }

    #[test]
    fn stat_preserves_regular_file_and_directory_kinds() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        fs::write(&file, b"text").unwrap();
        assert!(matches!(
            stat_sync(&file).unwrap(),
            FileStat {
                size: 4,
                kind: StatKind::File,
                ..
            }
        ));
        assert!(matches!(stat_sync(dir.path()).unwrap().kind, StatKind::Dir));
    }

    #[cfg(unix)]
    #[test]
    fn stat_keeps_link_kind_and_follows_the_target_for_size_and_time() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        let link = dir.path().join("alias");
        fs::write(&file, b"sample").unwrap();
        std::os::unix::fs::symlink(&file, &link).unwrap();
        let stat = stat_sync(&link).unwrap();
        assert!(matches!(stat.kind, StatKind::Symlink));
        assert_eq!(stat.size, 6);
        assert_eq!(stat.mtime, stat_sync(&file).unwrap().mtime);
    }

    #[test]
    fn overwrites_existing_target() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("note.txt");
        std::fs::write(&target, b"old").unwrap();
        write_atomic(&target, b"new").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_legacy_staging_symlink() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside.txt");
        std::fs::write(&outside, b"untouched").unwrap();

        let target = dir.path().join("note.txt");
        // Pre-stage a symlink at the legacy deterministic staging path.
        let legacy = dir.path().join(".note.txt.terax.tmp");
        symlink(&outside, &legacy).unwrap();

        write_atomic(&target, b"payload").unwrap();

        assert_eq!(std::fs::read(&target).unwrap(), b"payload");
        // The pre-staged symlink target must not have been written through.
        assert_eq!(std::fs::read(&outside).unwrap(), b"untouched");
    }
}
