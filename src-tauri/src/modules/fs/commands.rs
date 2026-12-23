use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use super::{grep, search, tree};
use crate::modules::workspace::WorkspaceEnv;

#[derive(Default)]
pub struct SearchState {
    explorer: Arc<AtomicU64>,
    palette: Arc<AtomicU64>,
}

// Supersede only the previous query from the same interactive surface.
fn start_query(generation: &Arc<AtomicU64>) -> impl Fn() -> bool + Send + Sync + 'static {
    let generation = Arc::clone(generation);
    let id = generation.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
    move || generation.load(Ordering::Relaxed) != id
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn fs_search(
    state: tauri::State<'_, SearchState>,
    root: String,
    query: String,
    limit: Option<usize>,
    workspace: Option<WorkspaceEnv>,
    show_hidden: Option<bool>,
) -> Result<search::SearchResult, String> {
    let cancel = start_query(&state.explorer);
    blocking(move || search::fs_search(cancel, root, query, limit, workspace, show_hidden)).await
}

#[tauri::command]
pub async fn fs_list_files(
    root: String,
    limit: Option<usize>,
    max_depth: Option<usize>,
    workspace: Option<WorkspaceEnv>,
    show_hidden: Option<bool>,
) -> Result<search::ListFilesResult, String> {
    blocking(move || search::fs_list_files(root, limit, max_depth, workspace, show_hidden)).await
}

#[tauri::command]
pub async fn fs_grep(
    pattern: String,
    root: String,
    glob: Option<Vec<String>>,
    case_insensitive: Option<bool>,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<grep::GrepResponse, String> {
    blocking(move || {
        grep::fs_grep(
            pattern,
            root,
            glob,
            case_insensitive,
            max_results,
            workspace,
        )
    })
    .await
}

#[tauri::command]
pub async fn fs_grep_interactive(
    state: tauri::State<'_, SearchState>,
    pattern: String,
    root: String,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<grep::GrepResponse, String> {
    let cancel = start_query(&state.palette);
    blocking(move || grep::fs_grep_interactive(&cancel, pattern, root, max_results, workspace))
        .await
}

#[tauri::command]
pub async fn fs_glob(
    pattern: String,
    root: String,
    max_results: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<grep::GlobResponse, String> {
    blocking(move || grep::fs_glob(pattern, root, max_results, workspace)).await
}

/// Lists immediate children of `path`. Dirs first, then files, each sorted
/// with `natural_cmp` (numeric-aware, case-insensitive). Dot-prefixed entries
/// (files and dirs) are hidden unless `show_hidden` is set. `git_decorations`
/// opts into the per-entry `gitignored` flag; off by default so non-explorer
/// callers pay nothing. The explorer and path completer opt out of file stats.
#[tauri::command]
pub async fn fs_read_dir(
    path: String,
    show_hidden: bool,
    git_decorations: Option<bool>,
    workspace: Option<WorkspaceEnv>,
    include_metadata: Option<bool>,
) -> Result<Vec<tree::DirEntry>, String> {
    blocking(move || {
        tree::read_dir_blocking(
            path,
            show_hidden,
            git_decorations,
            workspace,
            include_metadata.unwrap_or(true),
        )
    })
    .await
}

#[tauri::command]
pub async fn list_subdirs(
    path: String,
    show_hidden: bool,
    workspace: Option<WorkspaceEnv>,
) -> Result<Vec<String>, String> {
    blocking(move || tree::list_subdirs(path, show_hidden, workspace)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newer_queries_cancel_only_their_own_surface() {
        let state = SearchState::default();
        let first = start_query(&state.explorer);
        let content = start_query(&state.palette);
        let second = start_query(&state.explorer);
        assert!(first());
        assert!(!content());
        assert!(!second());
    }

    #[test]
    fn cancelled_explorer_walk_stops_before_ranking_entries() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("paper.pdf"), "").unwrap();
        let result = search::fs_search(
            || true,
            root.path().to_string_lossy().into_owned(),
            "paper".into(),
            None,
            None,
            None,
        )
        .unwrap();
        assert!(result.hits.is_empty());
    }
}
