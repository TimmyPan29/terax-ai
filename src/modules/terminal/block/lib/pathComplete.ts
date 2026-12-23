import { currentWorkspaceEnv } from "@/modules/workspace";
import { type Completion, startCompletion } from "@codemirror/autocomplete";
import { invoke } from "@tauri-apps/api/core";

type DirEntry = {
  name: string;
  kind: "file" | "dir" | "symlink";
};

export type PathResult = { fromOffset: number; options: Completion[] };

function joinRel(cwd: string, rel: string): string {
  if (!rel) return cwd;
  const base = cwd.endsWith("/") ? cwd.slice(0, -1) : cwd;
  const clean = rel.replace(/\/$/, "");
  return clean ? `${base}/${clean}` : base;
}

function resolveDir(dirPart: string, cwd: string): string | null {
  if (dirPart.startsWith("~")) return null; // home expansion not handled yet
  if (/^(?:[A-Za-z]:)?\//.test(dirPart)) return dirPart;
  return joinRel(cwd, dirPart);
}

// Completes the argument token against the terminal's live cwd. Directories get
// a trailing slash and re-trigger completion so the next level opens on accept.
export async function pathCompletions(
  token: string,
  cwd: string,
): Promise<PathResult | null> {
  const slash = token.lastIndexOf("/");
  const dirPart = slash >= 0 ? token.slice(0, slash + 1) : "";
  const base = slash >= 0 ? token.slice(slash + 1) : token;
  const dir = resolveDir(dirPart, cwd);
  if (!dir) return null;

  let entries: DirEntry[];
  try {
    entries = await invoke<DirEntry[]>("fs_read_dir", {
      includeMetadata: false,
      completionPrefix: base,
      path: dir,
      showHidden: base.startsWith("."),
      workspace: currentWorkspaceEnv(),
    });
  } catch {
    return null;
  }

  // Native code already filters, sorts directories first and caps results.
  const options = entries.map<Completion>((entry) => {
    if (entry.kind !== "dir") return { label: entry.name, type: "variable" };
    const insert = `${entry.name}/`;
    return {
      label: insert,
      type: "type",
      apply: (view, _completion, from, to) => {
        view.dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + insert.length },
        });
        startCompletion(view);
      },
    };
  });
  return { fromOffset: dirPart.length, options };
}
