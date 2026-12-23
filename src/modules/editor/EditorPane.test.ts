import { readFileSync } from "node:fs";
import { isPdfPath } from "@/lib/utils";
import { describe, expect, it } from "vitest";
import { traceEager } from "../../../scripts/eager-graph.mjs";

const stack = readFileSync(
  new URL("./EditorStack.tsx", import.meta.url),
  "utf8",
);
const pdf = readFileSync(new URL("./pdf/PdfPane.tsx", import.meta.url), "utf8");

describe("PDF preview integration", () => {
  it("routes PDFs directly to the lazy viewer without opening a text buffer", () => {
    expect(isPdfPath("paper.PDF")).toBe(true);
    expect(isPdfPath("paper.pdf.txt")).toBe(false);
    expect(stack).toContain(
      'lazy(() => import("@/modules/editor/pdf/PdfPane"))',
    );
    expect(stack).toMatch(/isPdfPath\(t.path\)\s*\?\s*\(\s*<PdfPane/);
    expect(pdf).not.toContain("<iframe");
    for (const entry of [
      "src/modules/editor/EditorStack.tsx",
      "src/modules/editor/pdf/PdfPane.tsx",
    ]) {
      const { files, hits } = traceEager(entry);
      expect([...hits.keys()]).toEqual([]);
      expect([...files].some((file) => file.endsWith("useDocument.ts"))).toBe(
        false,
      );
    }
  });

  it("retains search, reload, a per-tab asset URL and visibility controls", () => {
    expect(pdf).toContain("useImperativeHandle(");
    expect(pdf).toContain("openSearch,");
    expect(pdf).toContain("reload: onReload");
    expect(pdf).toContain("crypto.randomUUID()");
    expect(pdf).toContain("${assetUrl}-${reloadRevision}");
    expect(stack).toContain("key={t.path}");
    expect(stack).toContain("visible={visible}");
  });
});
