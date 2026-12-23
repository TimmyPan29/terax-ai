import { invoke } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  currentWorkspaceEnv,
  useWorkspaceEnvStore,
  workspaceScopeKey,
} from "@/modules/workspace";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  executeBatchMove,
  excludeNestedSources,
  type FsMoveResult,
} from "./batchMove";
import { missingDirectories, visibleDirectories } from "./treePaths";
import { listenFsChanged, watchAdd, watchRemove } from "./watch";

export type DirEntry = {
  name: string;
  kind: "file" | "dir" | "symlink";
  gitignored: boolean;
};

type DeleteBatchResult = { deleted: string[]; failed: number };

type ChildrenState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; entries: DirEntry[] }
  | { status: "error"; message: string };

type TreeState = Record<string, ChildrenState>;

export type PendingCreate = {
  parentPath: string;
  kind: "file" | "dir";
};

export function joinPath(parent: string, name: string): string {
  if (parent.endsWith("/")) return `${parent}${name}`;
  return `${parent}/${name}`;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  if (i <= 0) return "/";
  return path.slice(0, i);
}

const EXPANSION_CACHE_LIMIT = 8;
const expansionCache = new Map<string, string[]>();

function rememberExpansion(root: string, expanded: Set<string>): void {
  expansionCache.delete(root);
  if (expanded.size > 0) expansionCache.set(root, [...expanded]);
  while (expansionCache.size > EXPANSION_CACHE_LIMIT) {
    const oldest = expansionCache.keys().next().value;
    if (oldest === undefined) break;
    expansionCache.delete(oldest);
  }
}

function recallExpansion(root: string): string[] {
  const v = expansionCache.get(root);
  if (!v) return [];
  expansionCache.delete(root);
  expansionCache.set(root, v);
  return v;
}

function isUnder(key: string, root: string): boolean {
  return key === root || key.startsWith(root.endsWith("/") ? root : `${root}/`);
}

// File saves that only bump mtime must not redraw the tree.
function sameDirListing(a: DirEntry[], b: DirEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].name !== b[i].name ||
      a[i].kind !== b[i].kind ||
      a[i].gitignored !== b[i].gitignored
    )
      return false;
  }
  return true;
}

type Options = {
  onPathRenamed?: (from: string, to: string) => void;
  onPathsDeleted?: (paths: string[]) => void;
  canReplacePath?: (path: string) => boolean;
};

export function useFileTree(rootPath: string | null, options?: Options) {
  const workspace = useWorkspaceEnvStore((s) => s.env);
  const workspaceKey = workspaceScopeKey(workspace);
  const showHidden = usePreferencesStore((s) => s.showHidden);
  const gitDecorations = usePreferencesStore((s) => s.explorerGitDecorations);
  const listingPrefs = useRef({ showHidden, gitDecorations });
  const [nodes, setNodes] = useState<TreeState>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [pendingCreate, setPendingCreate] = useState<PendingCreate | null>(
    null,
  );
  const [renaming, setRenaming] = useState<string | null>(null);

  const expandedRef = useRef(expanded);
  const nodesRef = useRef(nodes);
  const watchedRef = useRef<Set<string>>(new Set());
  const optionsRef = useRef(options);
  const scopeKey = `${workspaceKey}\u0000${rootPath ?? ""}`;
  const scopeKeyRef = useRef(scopeKey);
  const scopeGenerationRef = useRef(0);
  const requestsRef = useRef(new Map<string, symbol>());
  const conflictPromptsRef = useRef<Map<string | number, () => void>>(
    new Map(),
  );

  const cancelConflictPrompts = useCallback(() => {
    for (const cancel of [...conflictPromptsRef.current.values()]) cancel();
    conflictPromptsRef.current.clear();
  }, []);

  useLayoutEffect(() => {
    optionsRef.current = options;
  }, [options]);

  useLayoutEffect(() => {
    if (scopeKeyRef.current !== scopeKey) {
      cancelConflictPrompts();
      scopeGenerationRef.current++;
      requestsRef.current.clear();
    }
    scopeKeyRef.current = scopeKey;
  }, [scopeKey, cancelConflictPrompts]);

  useEffect(
    () => () => {
      scopeKeyRef.current = "";
      scopeGenerationRef.current++;
      cancelConflictPrompts();
    },
    [cancelConflictPrompts],
  );

  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  const fetchChildren = useCallback(
    async (path: string) => {
      if (!watchedRef.current.has(path)) return;
      const generation = scopeGenerationRef.current;
      const request = Symbol();
      requestsRef.current.set(path, request);
      const isCurrent = () =>
        generation === scopeGenerationRef.current &&
        requestsRef.current.get(path) === request;
      if (nodesRef.current[path]?.status !== "loaded") {
        setNodes((s) => ({ ...s, [path]: { status: "loading" } }));
      }
      try {
        const entries = await invoke<DirEntry[]>("fs_read_dir", {
          includeMetadata: false,
          path,
          ...listingPrefs.current,
          workspace,
        });

        if (!isCurrent()) return;

        const prev = nodesRef.current[path];
        if (
          prev?.status === "loaded" &&
          sameDirListing(prev.entries, entries)
        ) {
          return;
        }

        const dead = missingDirectories(
          path,
          entries,
          watchedRef.current,
          expandedRef.current,
        );
        setNodes((s) => {
          const next = { ...s };
          for (const key of dead) delete next[key];
          next[path] = { status: "loaded", entries };
          return next;
        });

        if (dead.size > 0) {
          setExpanded((c) => {
            let changed = false;
            const n = new Set(c);
            for (const d of dead) if (n.delete(d)) changed = true;
            return changed ? n : c;
          });
          const toUnwatch: string[] = [];
          for (const d of dead) {
            requestsRef.current.delete(d);
            if (watchedRef.current.delete(d)) toUnwatch.push(d);
          }
          watchRemove(toUnwatch, workspace);
        }
      } catch (e) {
        if (!isCurrent()) return;
        setNodes((s) => ({
          ...s,
          [path]: { status: "error", message: String(e) },
        }));
      } finally {
        if (isCurrent()) requestsRef.current.delete(path);
      }
    },
    [workspace],
  );

  const activate = useCallback(
    (path: string, paths: ReadonlySet<string>) => {
      const added = visibleDirectories(path, paths).filter(
        (p) => !watchedRef.current.has(p),
      );
      for (const p of added) watchedRef.current.add(p);
      watchAdd(added, workspace);
      for (const p of added) void fetchChildren(p);
    },
    [workspace, fetchChildren],
  );

  // Include in-flight listings so a late response cannot restore old prefs.
  useEffect(() => {
    const prev = listingPrefs.current;
    if (
      prev.showHidden === showHidden &&
      prev.gitDecorations === gitDecorations
    )
      return;
    listingPrefs.current = { showHidden, gitDecorations };
    for (const path of watchedRef.current) void fetchChildren(path);
  }, [showHidden, gitDecorations, fetchChildren]);

  // Root change → restore the cached expansion for this root, re-scope watches,
  // and persist the outgoing root's expansion on the way out.
  useEffect(() => {
    if (!rootPath) {
      setNodes({});
      setExpanded(new Set());
      setPendingCreate(null);
      setRenaming(null);
      return;
    }
    setPendingCreate(null);
    setRenaming(null);

    const restored = new Set(recallExpansion(scopeKey));
    setExpanded(restored);
    setNodes({});
    // Sync the ref synchronously: nodesRef only updates after the next render,
    // so without this a fast (cached) fetchChildren below would read the stale
    // pre-clear "loaded" node, hit the sameDirListing early-return, and skip
    // re-populating — leaving a valid root with an empty tree when rootPath
    // changes rapidly (e.g. switching folders in quick succession).
    nodesRef.current = {};

    activate(rootPath, restored);

    return () => {
      rememberExpansion(scopeKey, expandedRef.current);
      watchRemove([...watchedRef.current], workspace);
      watchedRef.current.clear();
      requestsRef.current.clear();
    };
  }, [rootPath, scopeKey, workspace, activate]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listenFsChanged((paths) => {
      const current = nodesRef.current;
      const dirs = new Set<string>();
      for (const p of paths) {
        const parent = dirname(p);
        if (current[parent]?.status === "loaded") dirs.add(parent);
        if (current[p]?.status === "loaded") dirs.add(p);
      }
      for (const d of dirs) void fetchChildren(d);
    }).then((un) => {
      if (alive) unlisten = un;
      else un();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [fetchChildren]);

  const expand = useCallback(
    (path: string) => {
      if (expandedRef.current.has(path)) return;
      setExpanded((curr) => new Set(curr).add(path));
      activate(path, expandedRef.current);
    },
    [activate],
  );

  const toggle = useCallback(
    (path: string) => {
      if (!expandedRef.current.has(path)) {
        expand(path);
        return;
      }
      setExpanded((curr) => {
        const next = new Set(curr);
        next.delete(path);
        return next;
      });
      const removed = [...watchedRef.current].filter((p) => isUnder(p, path));
      for (const p of removed) {
        watchedRef.current.delete(p);
        requestsRef.current.delete(p);
      }
      watchRemove(removed, workspace);
      setNodes((curr) => {
        const next = { ...curr };
        for (const p of removed) delete next[p];
        return next;
      });
    },
    [expand, workspace],
  );

  const refresh = useCallback(
    (path: string) => {
      void fetchChildren(path);
    },
    [fetchChildren],
  );

  // --- mutations ---

  const beginCreate = useCallback(
    (parentPath: string, kind: "file" | "dir") => {
      setRenaming(null);
      setPendingCreate({ parentPath, kind });
      // Ensure the parent is expanded so the input row is visible.
      if (rootPath && parentPath !== rootPath) expand(parentPath);
    },
    [rootPath, expand],
  );

  const cancelCreate = useCallback(() => setPendingCreate(null), []);

  const commitCreate = useCallback(
    async (name: string) => {
      if (!pendingCreate) return;
      const trimmed = name.trim();
      if (!trimmed) {
        setPendingCreate(null);
        return;
      }
      const path = joinPath(pendingCreate.parentPath, trimmed);
      const cmd =
        pendingCreate.kind === "dir" ? "fs_create_dir" : "fs_create_file";
      try {
        await invoke(cmd, { path, workspace: currentWorkspaceEnv() });
        await fetchChildren(pendingCreate.parentPath);
      } catch (e) {
        console.error(`${cmd} failed:`, e);
      } finally {
        setPendingCreate(null);
      }
    },
    [pendingCreate, fetchChildren],
  );

  const beginRename = useCallback((path: string) => {
    setPendingCreate(null);
    setRenaming(path);
  }, []);

  const cancelRename = useCallback(() => setRenaming(null), []);

  const commitRename = useCallback(
    async (newName: string) => {
      if (!renaming) return;
      const trimmed = newName.trim();
      const parent = dirname(renaming);
      const oldName = renaming.slice(parent === "/" ? 1 : parent.length + 1);
      if (!trimmed || trimmed === oldName) {
        setRenaming(null);
        return;
      }
      const to = joinPath(parent, trimmed);
      try {
        await invoke("fs_rename", {
          from: renaming,
          to,
          workspace,
        });
        optionsRef.current?.onPathRenamed?.(renaming, to);
        if (scopeKeyRef.current === scopeKey) await fetchChildren(parent);
      } catch (e) {
        console.error("fs_rename failed:", e);
      } finally {
        setRenaming(null);
      }
    },
    [renaming, workspace, scopeKey, fetchChildren],
  );

  const deletePath = useCallback(
    async (path: string) => {
      try {
        await invoke("fs_delete", { path, workspace });
        optionsRef.current?.onPathsDeleted?.([path]);
        if (scopeKeyRef.current === scopeKey) {
          await fetchChildren(dirname(path));
        }
      } catch (e) {
        console.error("fs_delete failed:", e);
      }
    },
    [workspace, scopeKey, fetchChildren],
  );

  const deletePaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      const topLevelPaths = excludeNestedSources(paths);
      const run = async () => {
        if (scopeKeyRef.current !== scopeKey) return;
        const { deleted, failed } = await invoke<DeleteBatchResult>(
          "fs_delete_batch",
          { paths: topLevelPaths, root: rootPath ?? "", workspace },
        );
        if (deleted.length > 0) {
          optionsRef.current?.onPathsDeleted?.(deleted);
        }
        if (scopeKeyRef.current === scopeKey) {
          const parents = new Set(deleted.map(dirname));
          await Promise.all([...parents].map((path) => fetchChildren(path)));
        }
        if (failed > 0) toast.error("Delete failed for one or more items");
      };
      await run();
    },
    [workspace, rootPath, scopeKey, fetchChildren],
  );

  const resolveMoveConflict = useCallback(
    (name: string) =>
      new Promise<"replace" | "skip">((resolve) => {
        let settled = false;
        let id: string | number;
        const finish = (resolution: "replace" | "skip", dismiss: boolean) => {
          if (settled) return;
          settled = true;
          conflictPromptsRef.current.delete(id);
          resolve(resolution);
          if (dismiss) toast.dismiss(id);
        };
        id = toast.warning(`"${name}" already exists`, {
          duration: Infinity,
          action: {
            label: "Replace",
            onClick: () => finish("replace", true),
          },
          cancel: { label: "Skip", onClick: () => finish("skip", true) },
          onDismiss: () => finish("skip", false),
        });
        conflictPromptsRef.current.set(id, () => finish("skip", true));
      }),
    [],
  );

  const movePaths = useCallback(
    async (sources: string[], toDir: string) => {
      if (sources.length === 0) return;
      const run = async () => {
        if (scopeKeyRef.current !== scopeKey) return;
        const parents = new Set<string>([toDir]);
        const outcome = await executeBatchMove(sources, toDir, {
          move: (item, expectedConflict) =>
            invoke<FsMoveResult>("fs_move", {
              from: item.from,
              to: item.to,
              root: rootPath ?? "",
              expectedConflict,
              workspace,
            }),
          resolveConflict: (item) => resolveMoveConflict(item.name),
          canReplace: (item) =>
            optionsRef.current?.canReplacePath?.(item.to) ?? true,
          onMoved: (item) => {
            parents.add(dirname(item.from));
            optionsRef.current?.onPathRenamed?.(item.from, item.to);
          },
          isCurrent: () => scopeKeyRef.current === scopeKey,
        });

        if (scopeKeyRef.current === scopeKey && outcome.moved > 0) {
          await Promise.all([...parents].map((path) => fetchChildren(path)));
        }
        if (outcome.blocked > 0) {
          toast.warning("Close destination before replacing");
        }
        if (outcome.failures > 0) {
          toast.error(
            outcome.moved > 0 ? "Some items could not be moved" : "Move failed",
          );
        }
      };
      await run();
    },
    [workspace, rootPath, scopeKey, resolveMoveConflict, fetchChildren],
  );

  return {
    nodes,
    expanded,
    pendingCreate,
    renaming,
    toggle,
    expand,
    refresh,
    beginCreate,
    cancelCreate,
    commitCreate,
    beginRename,
    cancelRename,
    commitRename,
    deletePath,
    deletePaths,
    movePaths,
    joinPath,
  };
}
