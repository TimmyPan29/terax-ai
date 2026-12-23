import { useEffect, useState } from "react";
import { useWorkspaceEnvStore, type WorkspaceEnv } from "@/modules/workspace";
import { type FileIndex, loadWorkspaceFiles } from "../lib/workspaceFileIndex";

export type WorkspaceFilesState = FileIndex & { indexing: boolean };

const EMPTY = { files: [], truncated: false, indexing: false };
const LOADING = { ...EMPTY, indexing: true };

export function useWorkspaceFiles(
  workspaceRoot: string | null,
  enabled: boolean,
): WorkspaceFilesState {
  const workspace = useWorkspaceEnvStore((s) => s.env);
  const root = enabled ? workspaceRoot : null;
  const [result, setResult] = useState<{
    workspace: WorkspaceEnv;
    root: string;
    state: WorkspaceFilesState;
  } | null>(null);

  useEffect(() => {
    if (!root) {
      setResult(null);
      return;
    }

    let cancelled = false;
    const finish = (index: FileIndex) => {
      if (cancelled) return;
      setResult({ workspace, root, state: { ...index, indexing: false } });
    };
    void loadWorkspaceFiles(root, workspace).then(finish, () => finish(EMPTY));
    return () => {
      cancelled = true;
    };
  }, [root, workspace]);

  if (!root) return EMPTY;
  // Never display a previous project's matches while switching roots or WSL.
  if (result?.root !== root || result.workspace !== workspace) return LOADING;
  return result.state;
}
