import { describe, expect, it } from "vitest";
import { fileIconUrl, folderIconUrl } from "./iconResolver";

describe("explorer icons", () => {
  it("matches filenames and compound extensions case-insensitively", () => {
    const fallback = fileIconUrl("no-extension");
    expect(fallback).toMatch(/^data:image\/svg\+xml/);
    expect(fileIconUrl("package.json")).not.toBe(fileIconUrl("other.json"));
    expect(fileIconUrl("paper.final.PDF")).toBe(fileIconUrl("paper.pdf"));
    expect(fileIconUrl("paper.pdf")).not.toBe(fallback);
  });

  it("distinguishes open folders and safely falls back for inherited names", () => {
    expect(folderIconUrl("src", true)).not.toBe(folderIconUrl("src", false));
    for (const name of ["constructor", "__proto__"]) {
      expect(folderIconUrl(name, true)).toBe(folderIconUrl("", true));
      expect(fileIconUrl(name)).toBe(fileIconUrl("no-extension"));
      expect(fileIconUrl(`foo.${name}`)).toBe(fileIconUrl("no-extension"));
    }
  });
});
