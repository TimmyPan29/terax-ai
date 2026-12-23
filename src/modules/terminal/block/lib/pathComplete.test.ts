import { beforeEach, describe, expect, it, vi } from "vitest";
import { pathCompletions } from "./pathComplete";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/modules/workspace", () => ({
  currentWorkspaceEnv: () => ({ kind: "local" }),
}));

describe("terminal path completion", () => {
  beforeEach(() => {
    invoke.mockReset().mockResolvedValue([]);
  });

  it.each([
    ["", "/", "/", ""],
    ["Fi", "C:/", "C:/", "Fi"],
    ["src/.e", "/work/", "/work/src", ".e"],
    ["/usr/bi", "/work", "/usr/", "bi"],
    ["C:/src/t", "D:/work", "C:/src/", "t"],
  ])(
    "filters %s from %s on the native side",
    async (token, cwd, path, prefix) => {
      await pathCompletions(token, cwd);
      expect(invoke).toHaveBeenCalledExactlyOnceWith("fs_read_dir", {
        path,
        includeMetadata: false,
        completionPrefix: prefix,
        showHidden: prefix.startsWith("."),
        workspace: { kind: "local" },
      });
    },
  );

  it("keeps the replacement offset and native order for files and folders", async () => {
    invoke.mockResolvedValueOnce([
      { name: "test-dir", kind: "dir" },
      { name: "test2.ts", kind: "file" },
      { name: "test10.ts", kind: "file" },
    ]);
    const result = await pathCompletions("src/test", "/work");
    expect(result?.fromOffset).toBe(4);
    expect(result?.options.map((item) => item.label)).toEqual([
      "test-dir/",
      "test2.ts",
      "test10.ts",
    ]);
  });
});
