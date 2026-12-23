use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::path::PathBuf;

use ignore::WalkBuilder;
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::Serialize;

use super::to_canon;
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

#[derive(Serialize)]
pub struct SearchHit {
    /// Absolute path of the matched file.
    pub path: String,
    /// Path relative to the search root, for display.
    pub rel: String,
    /// File name only.
    pub name: String,
    pub is_dir: bool,
}

#[derive(Serialize)]
pub struct SearchResult {
    pub hits: Vec<SearchHit>,
    /// True if the scan stopped at the entry budget.
    pub truncated: bool,
}

/// Hard cap on entries the walker is allowed to visit before bailing. Protects
/// against pathological roots like $HOME where there's no .gitignore and the
/// tree is effectively unbounded.
const MAX_SCANNED: usize = 50_000;

/// Directory names pruned unconditionally — they're rarely useful in a
/// file-explorer search and they dominate scan time when present.
const PRUNE_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    ".cache",
    ".venv",
    "__pycache__",
];

pub fn fs_search(
    cancel: impl Fn() -> bool,
    root: String,
    query: String,
    limit: Option<usize>,
    workspace: Option<WorkspaceEnv>,
    show_hidden: Option<bool>,
) -> Result<SearchResult, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(SearchResult {
            hits: Vec::new(),
            truncated: false,
        });
    }
    let cap = limit.unwrap_or(200).min(1000);
    let show_hidden = show_hidden.unwrap_or(false);
    let workspace = WorkspaceEnv::from_option(workspace);
    let root_path = resolve_path(&root, &workspace);
    if !root_path.is_dir() {
        return Err(format!("not a directory: {root}"));
    }

    if cap == 0 {
        return Ok(SearchResult {
            hits: Vec::new(),
            truncated: false,
        });
    }
    let walker = WalkBuilder::new(&root_path)
        .hidden(!show_hidden)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .parents(true)
        .follow_links(false)
        .filter_entry(|dent| {
            // Prune known-heavy dirs even when no .gitignore is present (e.g.
            // searching from $HOME).
            if dent.depth() == 0 {
                return true;
            }
            match dent.file_name().to_str() {
                Some(name) => !PRUNE_DIRS.contains(&name),
                None => true,
            }
        })
        .build();

    let mut entries = walker.flatten().take_while(|_| !cancel());
    let candidates = entries.by_ref().take(MAX_SCANNED).filter_map(|dent| {
        if dent.depth() == 0 {
            return None;
        }
        let rel = to_canon(dent.path().strip_prefix(&root_path).ok()?);
        let is_dir = dent.file_type().is_some_and(|kind| kind.is_dir());
        Some((rel, dent.into_path(), is_dir))
    });
    let hits = rank_fuzzy(candidates, q, cap)
        .into_iter()
        .map(|item| SearchHit {
            path: display_path(&item.path, &root_path, &root, &workspace),
            name: item
                .path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            rel: item.rel,
            is_dir: item.is_dir,
        })
        .collect();
    Ok(SearchResult {
        hits,
        truncated: entries.next().is_some(),
    })
}

#[derive(Eq, PartialEq, Ord, PartialOrd)]
struct RankedPath {
    // The heap root is the worst match. Walk order preserves stable ties.
    rank: (Reverse<u32>, usize, usize),
    rel: String,
    path: PathBuf,
    is_dir: bool,
}

fn rank_fuzzy(
    candidates: impl IntoIterator<Item = (String, PathBuf, bool)>,
    query: &str,
    cap: usize,
) -> Vec<RankedPath> {
    if cap == 0 {
        return Vec::new();
    }
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
    let mut buf = Vec::new();
    let mut best = BinaryHeap::<RankedPath>::with_capacity(cap);
    for (index, (rel, path, is_dir)) in candidates.into_iter().enumerate() {
        let Some(score) = pattern.score(Utf32Str::new(&rel, &mut buf), &mut matcher) else {
            continue;
        };
        let rank = (Reverse(score), rel.len(), index);
        let item = RankedPath {
            rank,
            rel,
            path,
            is_dir,
        };
        if best.len() < cap {
            best.push(item);
        } else if let Some(mut worst) = best.peek_mut() {
            if rank < worst.rank {
                *worst = item;
            }
        }
    }
    best.into_sorted_vec()
}

#[derive(Serialize)]
pub struct ListFilesResult {
    pub files: Vec<String>,
    pub truncated: bool,
}

pub fn fs_list_files(
    root: String,
    limit: Option<usize>,
    max_depth: Option<usize>,
    workspace: Option<WorkspaceEnv>,
    show_hidden: Option<bool>,
) -> Result<ListFilesResult, String> {
    const DEFAULT_LIMIT: usize = 2_000;
    const HARD_LIMIT: usize = 10_000;
    const DEFAULT_DEPTH: usize = 8;
    const HARD_DEPTH: usize = 16;

    let cap = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, HARD_LIMIT);
    let depth = max_depth.unwrap_or(DEFAULT_DEPTH).clamp(1, HARD_DEPTH);
    let show_hidden = show_hidden.unwrap_or(false);
    let workspace = WorkspaceEnv::from_option(workspace);
    let root_path = resolve_path(&root, &workspace);
    if !root_path.is_dir() {
        return Err(format!("not a directory: {root}"));
    }

    let walker = WalkBuilder::new(&root_path)
        .hidden(!show_hidden)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .parents(true)
        .follow_links(false)
        .max_depth(Some(depth))
        .filter_entry(|dent| {
            if dent.depth() == 0 {
                return true;
            }
            match dent.file_name().to_str() {
                Some(name) => !PRUNE_DIRS.contains(&name),
                None => true,
            }
        })
        .build();

    let mut files: Vec<String> = Vec::with_capacity(cap.min(256));
    let mut scanned: usize = 0;
    let mut truncated = false;

    for dent in walker.flatten() {
        scanned += 1;
        if scanned > MAX_SCANNED {
            truncated = true;
            break;
        }
        let is_file = dent.file_type().map(|t| t.is_file()).unwrap_or(false);
        if !is_file {
            continue;
        }
        let path = dent.path();
        let rel = match path.strip_prefix(&root_path) {
            Ok(r) => to_canon(r),
            Err(_) => continue,
        };
        if rel.is_empty() {
            continue;
        }
        files.push(rel);
        if files.len() >= cap {
            truncated = true;
            break;
        }
    }

    files.sort_by_cached_key(|a| a.to_lowercase());
    Ok(ListFilesResult { files, truncated })
}

fn display_path(
    path: &std::path::Path,
    root_path: &std::path::Path,
    root_display: &str,
    workspace: &WorkspaceEnv,
) -> String {
    if workspace.is_wsl() {
        if let Ok(rel) = path.strip_prefix(root_path) {
            let rel = to_canon(rel);
            return if rel.is_empty() {
                root_display.to_string()
            } else if root_display.ends_with('/') {
                format!("{root_display}{rel}")
            } else {
                format!("{root_display}/{rel}")
            };
        }
    }
    to_canon(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(rel: &str) -> (String, PathBuf, bool) {
        (rel.to_string(), PathBuf::from(rel), false)
    }

    #[test]
    fn bounded_ranking_matches_stable_full_sort() {
        let paths = (0..600)
            .map(|i| format!("src/{}/file{idx:03}.rs", "子".repeat(i % 7), idx = 599 - i))
            .collect::<Vec<_>>();
        for query in ["file", "src", "子", "F", "f1", "none"] {
            let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
            let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
            let mut buf = Vec::new();
            let mut expected = paths
                .iter()
                .filter_map(|rel| {
                    let score = pattern.score(Utf32Str::new(rel, &mut buf), &mut matcher)?;
                    Some((Reverse(score), rel.len(), rel.as_str()))
                })
                .collect::<Vec<_>>();
            expected.sort_by_key(|&(score, len, _)| (score, len));
            for cap in [0, 1, 8, 200, 1000] {
                let out = rank_fuzzy(paths.iter().map(|s| hit(s)), query, cap);
                assert_eq!(
                    out.iter().map(|item| item.rel.as_str()).collect::<Vec<_>>(),
                    expected
                        .iter()
                        .take(cap)
                        .map(|item| item.2)
                        .collect::<Vec<_>>()
                );
            }
        }
    }

    #[test]
    fn rank_fuzzy_prefers_name_and_shorter_path() {
        let cands = vec![
            hit("src/deeply/nested/config.rs"),
            hit("config.rs"),
            hit("src/main.rs"),
        ];
        let out = rank_fuzzy(cands, "config", 10);
        assert_eq!(out[0].rel, "config.rs");
        assert!(!out.iter().any(|h| h.rel == "src/main.rs"));
    }

    #[test]
    fn rank_fuzzy_matches_subsequence() {
        let cands = vec![hit("CommandPalette.tsx"), hit("readme.md")];
        let out = rank_fuzzy(cands, "cmdp", 10);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].rel, "CommandPalette.tsx");
    }
}
