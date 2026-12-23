import { describe, expect, it } from "vitest";
import { missingDirectories, visibleDirectories } from "./treePaths";

describe("file explorer watch scope", () => {
  it("suspends nested watches and restores only expanded branches", () => {
    const expanded = new Set([
      "/r/src/a",
      "/r/src/a/b",
      "/r/src/c/d",
      "/r/src2",
    ]);
    expect(visibleDirectories("/r", expanded)).toEqual(["/r", "/r/src2"]);
    expect(visibleDirectories("/r/src", expanded)).toEqual([
      "/r/src",
      "/r/src/a",
      "/r/src/a/b",
    ]);
  });

  it.each(["/", "C:/", "//host/share/"])(
    "handles a root ending in a slash (%s)",
    (root) => {
      const a = `${root}a`;
      const b = `${a}/b`;
      const expanded = new Set([a, b, `${root}ab`]);
      expect(visibleDirectories(root, expanded)).toEqual([root, ...expanded]);
      expect(
        missingDirectories(
          root,
          [{ name: "ab", kind: "dir" }],
          new Set([root]),
          expanded,
        ),
      ).toEqual(new Set([a, b]));
    },
  );

  it("drops hidden descendants when a directory is deleted or becomes a file", () => {
    const watched = new Set(["/r", "/r/keep", "/r/keep/a", "/r/gone"]);
    const expanded = new Set([
      "/r/gone",
      "/r/changed/b",
      "/r/keep",
      "/r/keep/a",
      "/r2/keep",
    ]);
    const entries = [
      { name: "keep", kind: "dir" },
      { name: "changed", kind: "file" },
    ];
    expect(missingDirectories("/r", entries, watched, expanded)).toEqual(
      new Set(["/r/gone", "/r/changed/b"]),
    );
  });
});
