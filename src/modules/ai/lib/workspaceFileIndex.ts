import { invoke } from "@tauri-apps/api/core";
import { type WorkspaceEnv, workspaceScopeKey } from "@/modules/workspace";

export type FileIndex = { files: string[]; truncated: boolean };

const CACHE_TTL_MS = 60_000;
// Each root holds up to 2,000 paths. Count pending loads against the same cap.
const MAX_ROOTS = 4;
const cache = new Map<
  string,
  { expires: number; result: Promise<FileIndex> }
>();

export function loadWorkspaceFiles(
  root: string,
  workspace: WorkspaceEnv,
): Promise<FileIndex> {
  const key = `${workspaceScopeKey(workspace)}\0${root}`;
  const now = Date.now();
  for (const [id, entry] of cache) {
    if (entry.expires <= now) cache.delete(id);
  }
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.result;
  }

  const result = invoke<FileIndex>("fs_list_files", { root, workspace });
  const entry = { expires: Infinity, result };
  cache.set(key, entry);
  if (cache.size > MAX_ROOTS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  void result.then(
    () => {
      entry.expires = Date.now() + CACHE_TTL_MS;
    },
    () => {
      // A late failure must not evict a newer request for the same root.
      if (cache.get(key) === entry) cache.delete(key);
    },
  );
  return result;
}
