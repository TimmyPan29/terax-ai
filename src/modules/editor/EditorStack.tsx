import { cn, isMarkdownPath, isPdfPath } from "@/lib/utils";
import { type MarkdownViewMode, MarkdownViewToggle } from "@/modules/markdown";
import type { EditorTab, Tab } from "@/modules/tabs";
import { lazy, Suspense, useEffect, useRef } from "react";
import type { EditorPaneHandle } from "./EditorPane";

const EditorPane = lazy(() =>
  import("./EditorPane").then((m) => ({ default: m.EditorPane })),
);
const PdfPane = lazy(() => import("@/modules/editor/pdf/PdfPane"));

type Props = {
  tabs: Tab[];
  activeId: number;
  onDirtyChange: (id: number, dirty: boolean) => void;
  registerHandle: (id: number, handle: EditorPaneHandle | null) => void;
  onCloseTab: (id: number) => void;
  onSetMarkdownView: (id: number, mode: MarkdownViewMode) => void;
};

export function EditorStack({
  tabs,
  activeId,
  onDirtyChange,
  registerHandle,
  onCloseTab,
  onSetMarkdownView,
}: Props) {
  const editors = tabs.filter(
    (t): t is EditorTab => t.kind === "editor" && !t.cold,
  );

  // Stable per-tab callbacks. Inline arrows in `ref` and `onDirtyChange`
  // change identity every render, which makes React detach+reattach the ref
  // callback and re-invoke `onDirtyChange`, triggering setState loops in
  // the parent. Memoizing per id keeps each callback's identity stable.
  const registerRef = useRef(registerHandle);
  const dirtyRef = useRef(onDirtyChange);
  const closeRef = useRef(onCloseTab);

  useEffect(() => {
    registerRef.current = registerHandle;
  }, [registerHandle]);
  useEffect(() => {
    dirtyRef.current = onDirtyChange;
  }, [onDirtyChange]);
  useEffect(() => {
    closeRef.current = onCloseTab;
  }, [onCloseTab]);

  const refCallbacks = useRef(
    new Map<number, (h: EditorPaneHandle | null) => void>(),
  );
  const dirtyCallbacks = useRef(new Map<number, (dirty: boolean) => void>());
  const closeCallbacks = useRef(new Map<number, () => void>());

  const getRefCallback = (id: number) => {
    let cb = refCallbacks.current.get(id);
    if (!cb) {
      cb = (h: EditorPaneHandle | null) => registerRef.current(id, h);
      refCallbacks.current.set(id, cb);
    }
    return cb;
  };
  const getDirtyCallback = (id: number) => {
    let cb = dirtyCallbacks.current.get(id);
    if (!cb) {
      cb = (dirty: boolean) => dirtyRef.current(id, dirty);
      dirtyCallbacks.current.set(id, cb);
    }
    return cb;
  };
  const getCloseCallback = (id: number) => {
    let cb = closeCallbacks.current.get(id);
    if (!cb) {
      cb = () => closeRef.current(id);
      closeCallbacks.current.set(id, cb);
    }
    return cb;
  };

  // Drop callback entries for closed tabs to avoid unbounded growth.
  useEffect(() => {
    const live = new Set(editors.map((t) => t.id));
    for (const id of refCallbacks.current.keys()) {
      if (!live.has(id)) refCallbacks.current.delete(id);
    }
    for (const id of dirtyCallbacks.current.keys()) {
      if (!live.has(id)) dirtyCallbacks.current.delete(id);
    }
    for (const id of closeCallbacks.current.keys()) {
      if (!live.has(id)) closeCallbacks.current.delete(id);
    }
  }, [editors]);

  if (editors.length === 0) return null;
  return (
    <div className="relative h-full w-full">
      {editors.map((t) => {
        const visible = t.id === activeId;
        return (
          <div
            key={t.id}
            className={cn(
              "absolute inset-0",
              !visible && "invisible pointer-events-none",
            )}
            aria-hidden={!visible}
          >
            <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-background">
              {isMarkdownPath(t.path) && (
                <div className="flex h-9 shrink-0 items-center justify-end border-b border-border/60 px-3">
                  <MarkdownViewToggle
                    className="static"
                    mode={t.markdownView ?? "split"}
                    onChange={(mode) => onSetMarkdownView(t.id, mode)}
                  />
                </div>
              )}
              <div className="min-h-0 flex-1">
                <Suspense
                  fallback={
                    <div className="grid h-full place-items-center text-xs text-muted-foreground">
                      Loading…
                    </div>
                  }
                >
                  {isPdfPath(t.path) ? (
                    <PdfPane
                      key={t.path}
                      ref={getRefCallback(t.id)}
                      path={t.path}
                      visible={visible}
                    />
                  ) : (
                    <EditorPane
                      ref={getRefCallback(t.id)}
                      path={t.path}
                      overrideLanguage={t.overrideLanguage}
                      onDirtyChange={getDirtyCallback(t.id)}
                      onClose={getCloseCallback(t.id)}
                      markdownView={
                        isMarkdownPath(t.path)
                          ? (t.markdownView ?? "split")
                          : undefined
                      }
                      visible={visible}
                    />
                  )}
                </Suspense>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
