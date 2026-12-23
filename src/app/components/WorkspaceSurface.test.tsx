import type { Tab } from "@/modules/tabs";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceSurface } from "./WorkspaceSurface";

vi.mock("@/modules/terminal", () => ({ TerminalStack: () => null }));
vi.mock("@/modules/preview", () => ({ PreviewStack: () => "stack-preview" }));
vi.mock("@/modules/editor", () => ({
  EditorStack: () => "stack-editor",
  GitDiffStack: () => "stack-git-diff",
  AiDiffStack: () => "stack-ai-diff",
}));
vi.mock("@/modules/markdown", () => ({
  MarkdownStack: () => "stack-markdown",
}));
vi.mock("@/modules/git-history", () => ({
  GitHistoryStack: () => "stack-history",
}));

function mounted(tabs: Partial<Tab>[]) {
  const props = { tabs, activeId: 1, activeTab: tabs[0] } as ComponentProps<
    typeof WorkspaceSurface
  >;
  return (
    renderToStaticMarkup(<WorkspaceSurface {...props} />).match(
      /stack-[a-z-]+/g,
    ) ?? []
  );
}

describe("workspace feature loading", () => {
  it("does not mount lazy stacks for a terminal with cold restored tabs", () => {
    expect(
      mounted([
        { kind: "terminal" },
        { kind: "editor", cold: true },
        { kind: "markdown", cold: true },
        { kind: "preview", cold: true },
      ]),
    ).toEqual([]);
  });
  it("keeps previously opened panes alive when the active tab changes", () => {
    expect(
      mounted([
        { kind: "terminal" },
        { kind: "editor" },
        { kind: "preview" },
        { kind: "markdown" },
        { kind: "git-history" },
        { kind: "ai-diff" },
      ]),
    ).toEqual(["stack-editor", "stack-preview", "stack-markdown"]);
  });
  it.each([
    ["ai-diff", "stack-ai-diff"],
    ["git-diff", "stack-git-diff"],
    ["git-commit-file", "stack-git-diff"],
    ["git-history", "stack-history"],
  ] as const)("loads the active %s stack", (kind, stack) => {
    expect(mounted([{ kind }])).toEqual([stack]);
  });
});
