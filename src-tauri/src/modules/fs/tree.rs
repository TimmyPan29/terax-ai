use std::cmp::Ordering;
use std::collections::HashSet;
use std::path::Path;
use std::time::UNIX_EPOCH;

use ignore::WalkBuilder;
use serde::Serialize;

use crate::modules::workspace::{resolve_path, WorkspaceEnv};

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    File,
    Dir,
    Symlink,
}

#[derive(Serialize)]
pub struct DirEntry {
    pub name: String,
    pub kind: EntryKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// Milliseconds since UNIX epoch; 0 if unavailable.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mtime: Option<u64>,
    pub gitignored: bool,
}

// Whether `dir` is inside a git repo. Walks up only; never descends into
// siblings, so it does not touch protected macOS folders (Desktop, ...).
fn in_git_repo(dir: &Path) -> bool {
    let mut cur = dir;
    loop {
        if cur.join(".git").exists() {
            return true;
        }
        match cur.parent() {
            Some(p) => cur = p,
            None => return false,
        }
    }
}

// Immediate children of `dir` that git does not ignore. Outside a repo every
// name is returned, so nothing is dimmed.
fn git_non_ignored_names(dir: &Path, show_hidden: bool) -> HashSet<String> {
    WalkBuilder::new(dir)
        .hidden(!show_hidden)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(false)
        .parents(true)
        .max_depth(Some(1))
        .follow_links(false)
        .build()
        .flatten()
        .filter_map(|d| d.file_name().to_str().map(str::to_string))
        .collect()
}

fn natural_cmp_inner(a: &str, b: &str) -> Ordering {
    let a = a.as_bytes();
    let b = b.as_bytes();
    let mut ai = 0;
    let mut bi = 0;

    loop {
        match (a.get(ai).copied(), b.get(bi).copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(ac), Some(bc)) => {
                if ac.is_ascii_digit() && bc.is_ascii_digit() {
                    let a_end = ai
                        + a[ai..]
                            .iter()
                            .take_while(|byte| byte.is_ascii_digit())
                            .count();
                    let b_end = bi
                        + b[bi..]
                            .iter()
                            .take_while(|byte| byte.is_ascii_digit())
                            .count();
                    let a_run = &a[ai..a_end];
                    let b_run = &b[bi..b_end];
                    let a_zeros = a_run.iter().take_while(|byte| **byte == b'0').count();
                    let b_zeros = b_run.iter().take_while(|byte| **byte == b'0').count();
                    let a_number = &a_run[a_zeros..];
                    let b_number = &b_run[b_zeros..];

                    let ord = a_number.len().cmp(&b_number.len());
                    if ord != Ordering::Equal {
                        return ord;
                    }
                    let ord = a_number.cmp(b_number);
                    if ord != Ordering::Equal {
                        return ord;
                    }
                    let ord = a_run.len().cmp(&b_run.len());
                    if ord != Ordering::Equal {
                        return ord;
                    }
                    ai = a_end;
                    bi = b_end;
                } else {
                    let ord = ac.to_ascii_lowercase().cmp(&bc.to_ascii_lowercase());
                    if ord != Ordering::Equal {
                        return ord;
                    }
                    ai += 1;
                    bi += 1;
                }
            }
        }
    }
}

fn natural_cmp(a: &str, b: &str) -> Ordering {
    let a_folded = (!a.is_ascii()).then(|| a.to_lowercase());
    let b_folded = (!b.is_ascii()).then(|| b.to_lowercase());
    natural_cmp_inner(
        a_folded.as_deref().unwrap_or(a),
        b_folded.as_deref().unwrap_or(b),
    )
}

fn entry_info(
    entry: &std::fs::DirEntry,
    include_metadata: bool,
) -> Option<(EntryKind, Option<std::fs::Metadata>)> {
    if !include_metadata {
        if let Ok(kind) = entry.file_type() {
            if !kind.is_symlink() {
                return Some((
                    if kind.is_dir() {
                        EntryKind::Dir
                    } else {
                        EntryKind::File
                    },
                    None,
                ));
            }
        }
    }
    // Follow directory links for navigation, but keep dangling links visible.
    let (kind, meta) = match std::fs::metadata(entry.path()) {
        Ok(meta) if meta.is_dir() => (EntryKind::Dir, meta),
        Ok(meta) => (EntryKind::File, meta),
        Err(_) => (EntryKind::Symlink, entry.metadata().ok()?),
    };
    Some((kind, include_metadata.then_some(meta)))
}

const MAX_PATH_COMPLETIONS: usize = 200;

fn matches_prefix(name: &str, lower_prefix: &str) -> bool {
    if lower_prefix.is_empty() {
        return true;
    }
    if name.is_ascii() {
        return name
            .as_bytes()
            .get(..lower_prefix.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(lower_prefix.as_bytes()));
    }
    name.to_lowercase().starts_with(lower_prefix)
}

fn entry_order(a: &DirEntry, b: &DirEntry) -> Ordering {
    let rank = |k: &EntryKind| match k {
        EntryKind::Dir => 0,
        EntryKind::Symlink => 1,
        EntryKind::File => 2,
    };
    rank(&a.kind)
        .cmp(&rank(&b.kind))
        .then_with(|| natural_cmp(&a.name, &b.name))
}

pub(super) fn read_dir_blocking(
    path: String,
    show_hidden: bool,
    git_decorations: Option<bool>,
    workspace: Option<WorkspaceEnv>,
    include_metadata: bool,
    completion_prefix: Option<String>,
) -> Result<Vec<DirEntry>, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let root = resolve_path(&path, &workspace);
    let read = std::fs::read_dir(&root).map_err(|e| {
        log::debug!("fs_read_dir({}) failed: {e}", root.display());
        e.to_string()
    })?;

    // Gate on a real repo: outside one the walk is pointless and would probe
    // each child for a nested `.git`, which trips macOS folder-access prompts.
    let git_decorations = git_decorations.unwrap_or(false) && in_git_repo(&root);
    let git_visible = if git_decorations {
        git_non_ignored_names(&root, show_hidden)
    } else {
        HashSet::new()
    };

    let prefix = completion_prefix.map(|p| p.to_lowercase());
    let listings = read.filter_map(Result::ok).filter_map(|entry| {
        let name = entry.file_name().into_string().ok()?;

        if (name.starts_with('.') && !show_hidden)
            || prefix.as_deref().is_some_and(|p| !matches_prefix(&name, p))
        {
            return None;
        }

        let (kind, meta) = entry_info(&entry, include_metadata)?;
        let size = meta.as_ref().map(std::fs::Metadata::len);
        let mtime = meta.map(|m| {
            m.modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0)
        });

        let gitignored = git_decorations && !git_visible.contains(&name);
        Some(DirEntry {
            name,
            kind,
            size,
            mtime,
            gitignored,
        })
    });

    let mut entries = Vec::new();
    for entry in listings {
        entries.push(entry);
        // Periodic stable pruning preserves tie order and bounds memory even
        // for a blank completion prefix in a directory with millions of names.
        if prefix.is_some() && entries.len() == 2 * MAX_PATH_COMPLETIONS {
            entries.sort_by(entry_order);
            entries.truncate(MAX_PATH_COMPLETIONS);
        }
    }
    entries.sort_by(entry_order);
    if prefix.is_some() {
        entries.truncate(MAX_PATH_COMPLETIONS);
    }
    Ok(entries)
}

/// Lists immediate subdirectories of `path`. Kept for the CwdBreadcrumb.
///
/// Symlinks to directories are included (matches shell `cd` semantics).
/// Hidden entries are filtered by dot-prefix only.
pub fn list_subdirs(
    path: String,
    show_hidden: bool,
    workspace: Option<WorkspaceEnv>,
) -> Result<Vec<String>, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let root = resolve_path(&path, &workspace);
    let read = std::fs::read_dir(&root).map_err(|e| {
        log::debug!("list_subdirs({}) read_dir failed: {e}", root.display());
        e.to_string()
    })?;

    let mut dirs: Vec<String> = read
        .filter_map(Result::ok)
        .filter(|entry| match entry.file_type() {
            Ok(t) if t.is_dir() => true,
            Ok(t) if t.is_symlink() => std::fs::metadata(entry.path())
                .map(|m| m.is_dir())
                .unwrap_or(false),
            _ => false,
        })
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| show_hidden || !name.starts_with('.'))
        .collect();

    dirs.sort_by(|a, b| natural_cmp(a, b));
    Ok(dirs)
}

#[cfg(test)]
mod tests {
    use super::{natural_cmp, read_dir_blocking, EntryKind};
    use std::cmp::Ordering;

    #[test]
    fn directory_listing_preserves_visibility_sort_and_metadata() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("folder")).unwrap();
        std::fs::write(dir.path().join("file10"), b"123").unwrap();
        std::fs::write(dir.path().join("file2"), b"12").unwrap();
        std::fs::write(dir.path().join(".hidden"), b"hidden").unwrap();
        let path = dir.path().to_string_lossy().into_owned();
        let entries = read_dir_blocking(path.clone(), false, None, None, true, None).unwrap();
        assert_eq!(
            entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            vec!["folder", "file2", "file10"]
        );
        assert!(matches!(entries[0].kind, EntryKind::Dir));
        assert_eq!(entries[1].size, Some(2));
        assert!(read_dir_blocking(path, true, None, None, true, None)
            .unwrap()
            .iter()
            .any(|e| e.name == ".hidden"));
    }

    #[test]
    fn path_completions_match_a_filtered_full_listing_even_after_pruning() {
        let dir = tempfile::tempdir().unwrap();
        for i in (0..610).rev() {
            std::fs::write(dir.path().join(format!("file{i}.txt")), "").unwrap();
        }
        std::fs::create_dir(dir.path().join("file900")).unwrap();
        for name in ["École", "別紙", ".hidden", "other"] {
            std::fs::write(dir.path().join(name), "").unwrap();
        }
        let list = |prefix: Option<&str>| {
            read_dir_blocking(
                dir.path().to_string_lossy().into_owned(),
                true,
                None,
                None,
                false,
                prefix.map(str::to_owned),
            )
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect::<Vec<_>>()
        };
        let full = list(None);
        assert_eq!(full.len(), 615);
        for prefix in ["", "FiLe", "file1", "éC", "別", ".", "zzz"] {
            let expected = full
                .iter()
                .filter(|name| name.to_lowercase().starts_with(&prefix.to_lowercase()))
                .take(200)
                .cloned()
                .collect::<Vec<_>>();
            assert_eq!(list(Some(prefix)), expected);
        }
    }

    #[test]
    fn lightweight_listing_preserves_kinds_and_omits_unused_metadata() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("folder")).unwrap();
        std::fs::write(dir.path().join("paper.pdf"), "data").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("folder", dir.path().join("link")).unwrap();
            std::os::unix::fs::symlink("missing", dir.path().join("dangling")).unwrap();
        }
        let list = |metadata| {
            read_dir_blocking(
                dir.path().to_string_lossy().into_owned(),
                false,
                None,
                None,
                metadata,
                None,
            )
            .unwrap()
        };
        let mut expected = serde_json::to_value(list(true)).unwrap();
        for item in expected.as_array_mut().unwrap() {
            let fields = item.as_object_mut().unwrap();
            assert!(fields.remove("size").is_some());
            assert!(fields.remove("mtime").is_some());
        }
        assert_eq!(serde_json::to_value(list(false)).unwrap(), expected);
    }

    fn sorted(mut v: Vec<&str>) -> Vec<&str> {
        v.sort_by(|a, b| natural_cmp(a, b));
        v
    }

    #[test]
    fn numbers_sort_as_values_not_lexically() {
        assert_eq!(
            sorted(vec!["17", "170", "18", "3", "20", "171", "9"]),
            vec!["3", "9", "17", "18", "20", "170", "171"],
        );
    }

    #[test]
    fn numbers_embedded_in_names() {
        assert_eq!(
            sorted(vec!["10-x-plan.md", "2-x-plan.md", "1-x-plan.md"]),
            vec!["1-x-plan.md", "2-x-plan.md", "10-x-plan.md"],
        );
    }

    #[test]
    fn case_insensitive() {
        assert_eq!(natural_cmp("Apple", "apple"), Ordering::Equal);
        assert_eq!(natural_cmp("École", "école"), Ordering::Equal);
        assert_eq!(natural_cmp("Б2", "б2"), Ordering::Equal);
        assert_eq!(sorted(vec!["b", "A", "c"]), vec!["A", "b", "c"]);
        assert_eq!(sorted(vec!["École", "éclair"]), vec!["éclair", "École"]);
    }

    #[test]
    fn non_cased_unicode_keeps_code_point_order() {
        assert_eq!(sorted(vec!["나", "가", "다"]), vec!["가", "나", "다"]);
    }

    #[test]
    fn leading_zeros_are_a_total_order() {
        // Same value, differing zero padding: never Equal, and antisymmetric.
        assert_eq!(natural_cmp("007", "7"), Ordering::Greater);
        assert_eq!(natural_cmp("7", "007"), Ordering::Less);
        assert_eq!(sorted(vec!["v007", "v7", "v08"]), vec!["v7", "v007", "v08"]);
    }

    #[test]
    fn long_numbers_compare_without_overflow() {
        assert_eq!(
            natural_cmp("file99999999999999999999", "file100000000000000000000"),
            Ordering::Less,
        );
    }

    #[test]
    fn comparator_is_antisymmetric_and_transitive() {
        let names = [
            "", "A", "a", "É", "é", "Б", "б", "0", "00", "1", "file2", "file02", "file10", "가",
        ];

        for a in names {
            for b in names {
                assert_eq!(natural_cmp(a, b), natural_cmp(b, a).reverse());
                for c in names {
                    if natural_cmp(a, b) != Ordering::Greater
                        && natural_cmp(b, c) != Ordering::Greater
                    {
                        assert_ne!(natural_cmp(a, c), Ordering::Greater);
                    }
                }
            }
        }
    }
}
