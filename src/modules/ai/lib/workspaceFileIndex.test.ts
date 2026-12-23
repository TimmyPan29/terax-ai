import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_WORKSPACE } from "@/modules/workspace";
import { loadWorkspaceFiles } from "./workspaceFileIndex";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const local = (root: string) => loadWorkspaceFiles(root, LOCAL_WORKSPACE);

beforeEach(() => {
  invoke.mockReset().mockResolvedValue({ files: ["a.ts"], truncated: false });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("workspace file index", () => {
  it("shares pending reads, scopes paths by environment and expires them", async () => {
    vi.useFakeTimers();
    const root = "/work";
    const first = local(root);
    expect(local(root)).toBe(first);
    await first;
    vi.advanceTimersByTime(59_999);
    expect(local(root)).toBe(first);
    const wsl = { kind: "wsl", distro: "Debian" } as const;
    const other = loadWorkspaceFiles(root, wsl);
    expect(other).not.toBe(first);
    expect(invoke).toHaveBeenLastCalledWith("fs_list_files", {
      root,
      workspace: wsl,
    });
    await other;
    vi.advanceTimersByTime(1);
    expect(local(root)).not.toBe(first);
    expect(loadWorkspaceFiles(root, wsl)).toBe(other);
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("retains only the four most recently used projects", async () => {
    await Promise.all(["a", "b", "c", "d"].map(local));
    await local("a");
    await local("e");
    await local("a");
    expect(invoke).toHaveBeenCalledTimes(5);
    await local("b");
    expect(invoke).toHaveBeenCalledTimes(6);
  });

  it("retries a failed read", async () => {
    invoke.mockRejectedValueOnce(new Error("removed"));
    await expect(local("/missing")).rejects.toThrow("removed");
    await expect(local("/missing")).resolves.toMatchObject({ files: ["a.ts"] });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("ignores late failures after eviction and replacement", async () => {
    let reject!: (reason: Error) => void;
    invoke.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    const old = local("/return");
    await Promise.all(["1", "2", "3", "4"].map(local));
    const current = local("/return");
    reject(new Error("stale"));
    await expect(old).rejects.toThrow("stale");
    expect(local("/return")).toBe(current);
  });
});
