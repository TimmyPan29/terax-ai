// Tree paths use canonical forward slashes on all platforms.
const prefixOf = (path: string) => (path.endsWith("/") ? path : `${path}/`);

// Collapsed branches retain expansion preferences, but no watches or listings.
export function visibleDirectories(
  root: string,
  expanded: ReadonlySet<string>,
): string[] {
  const prefix = prefixOf(root);
  const visible = [root];
  for (const path of expanded) {
    if (!path.startsWith(prefix) || path === root) continue;
    let slash = path.indexOf("/", prefix.length);
    while (slash !== -1 && expanded.has(path.slice(0, slash))) {
      slash = path.indexOf("/", slash + 1);
    }
    if (slash === -1) visible.push(path);
  }
  return visible;
}

// Compare each tracked path's first child once, even after a bulk deletion.
export function missingDirectories(
  root: string,
  entries: readonly { name: string; kind: string }[],
  watched: ReadonlySet<string>,
  expanded: ReadonlySet<string>,
): Set<string> {
  const prefix = prefixOf(root);
  const missing = new Set<string>();
  for (const paths of [watched, expanded]) {
    for (const path of paths) {
      if (path !== root && path.startsWith(prefix)) missing.add(path);
    }
  }
  if (!missing.size) return missing;
  const live = new Set<string>();
  for (const entry of entries) if (entry.kind === "dir") live.add(entry.name);
  for (const path of missing) {
    const slash = path.indexOf("/", prefix.length);
    const name = path.slice(prefix.length, slash === -1 ? undefined : slash);
    if (live.has(name)) missing.delete(path);
  }
  return missing;
}
