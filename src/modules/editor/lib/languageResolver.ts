import type { Extension } from "@codemirror/state";
import {
  extensionMap,
  filenameMap,
  type LanguageDefinition,
} from "./languageDefinitions";

export interface LanguageResult {
  ext: Extension;
  name: string;
  /** Canonical language id (primary extension), in sync with the resolved mode. */
  id: string;
}

// The finite set of definitions bounds both maps. Aliases share one mode,
// including while the initial warm-up and editor mount overlap.
const cache = new Map<LanguageDefinition, LanguageResult>();
const pending = new Map<LanguageDefinition, Promise<LanguageResult>>();

function basenameOf(filename: string): string {
  const start =
    Math.max(filename.lastIndexOf("/"), filename.lastIndexOf("\\")) + 1;
  return filename.slice(start).toLowerCase();
}

function extOf(base: string): string | null {
  const dot = base.lastIndexOf(".");
  if (dot === -1 || dot === base.length - 1) return null;
  return base.slice(dot + 1);
}

function prefixOf(base: string): string | null {
  const dot = base.indexOf(".", base.startsWith(".") ? 1 : 0);
  return dot > 0 ? base.slice(0, dot) : null;
}

// Order: exact filename, real extension, then filename prefix scoped to
// name-based languages (so `Dockerfile.web` resolves while Go never captures
// `go.sum`).
function match(base: string): LanguageDefinition | undefined {
  const byName = filenameMap.get(base);
  if (byName) return byName;

  const ext = extOf(base);
  const byExt = ext && extensionMap.get(ext);
  if (byExt) return byExt;

  const prefix = prefixOf(base);
  return prefix ? filenameMap.get(prefix) : undefined;
}

export function resolveDisplayName(filename: string | null): string {
  if (!filename) return "Plain Text";
  const base = basenameOf(filename);
  const def = match(base);
  if (def) return def.name;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function resolveLanguageSync(filename: string): LanguageResult | null {
  const def = match(basenameOf(filename));
  return def ? (cache.get(def) ?? null) : null;
}

export async function resolveLanguage(
  filename: string,
): Promise<LanguageResult | null> {
  const def = match(basenameOf(filename));
  if (!def) return null;
  const cached = cache.get(def);
  if (cached) return cached;
  const loading = pending.get(def);
  if (loading) return loading;

  const load = def.loader().then((ext) => {
    const result = { ext, name: def.name, id: def.extensions[0] ?? "" };
    cache.set(def, result);
    return result;
  });
  pending.set(def, load);
  try {
    return await load;
  } finally {
    pending.delete(def);
  }
}

export function preloadLanguages(filenames: string[]): void {
  for (const f of filenames) void resolveLanguage(f).catch(() => {});
}
