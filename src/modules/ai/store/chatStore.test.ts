import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadAll, saveSessionsList } from "@/modules/ai/lib/sessions";
import { chats, touchChat, useChatStore } from "@/modules/ai/store/chatStore";

vi.mock("@/modules/ai/lib/sessions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ai/lib/sessions")>()),
  deleteSessionData: vi.fn(),
  loadAll: vi.fn(),
  saveSessionsList: vi.fn(),
  saveActiveId: vi.fn(),
}));

vi.mock("@/modules/ai/lib/todos", () => ({ deleteTodos: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  useChatStore.setState({
    sessionsHydrated: true,
    sessions: [],
    activeSessionId: null,
    panelOpen: false,
    chatStarted: false,
    mini: { open: false },
    focusSignal: 0,
    pendingPrefill: "previous selection",
  });
});

describe("chat runtime activation", () => {
  it.each(["toggleAgent", "openMini", "toggleMini", "newChat"] as const)(
    "starts on %s and keeps handling background work after close",
    (action) => {
      expect(useChatStore.getState().chatStarted).toBe(false);
      useChatStore.getState()[action]();
      expect(useChatStore.getState().chatStarted).toBe(true);
      useChatStore.getState().closeMini();
      expect(useChatStore.getState().chatStarted).toBe(true);
    },
  );
});

describe("AI agent toggle", () => {
  it("opens both surfaces atomically and requests input focus", () => {
    const updates: unknown[] = [];
    const off = useChatStore.subscribe((s) => updates.push(s));
    useChatStore.getState().toggleAgent();
    off();
    expect(updates).toHaveLength(1);
    expect(useChatStore.getState()).toMatchObject({
      panelOpen: true,
      mini: { open: true },
      focusSignal: 1,
      pendingPrefill: null,
    });
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
  ])("closes both when panel=%s and chat=%s", (panelOpen, miniOpen) => {
    useChatStore.setState({ panelOpen, mini: { open: miniOpen } });
    useChatStore.getState().toggleAgent();
    expect(useChatStore.getState()).toMatchObject({
      panelOpen: false,
      mini: { open: false },
      focusSignal: 0,
    });
  });

  it("requests focus again after closing and reopening", () => {
    for (let i = 0; i < 3; i++) useChatStore.getState().toggleAgent();
    expect(useChatStore.getState()).toMatchObject({
      panelOpen: true,
      mini: { open: true },
      focusSignal: 2,
    });
  });
});

describe("new AI chat", () => {
  it("creates a distinct thread, preserves history, opens both surfaces and focuses input", () => {
    const previous = {
      id: "previous",
      title: "Existing chat",
      createdAt: 1,
      updatedAt: 1,
    };
    useChatStore.setState({
      sessions: [previous],
      activeSessionId: previous.id,
    });
    useChatStore.getState().newChat();
    const first = useChatStore.getState().activeSessionId;
    expect(first).not.toBe(previous.id);
    expect(useChatStore.getState()).toMatchObject({
      panelOpen: true,
      mini: { open: true },
      focusSignal: 1,
      pendingPrefill: null,
      sessions: [
        expect.objectContaining({ id: first, title: "New chat" }),
        previous,
      ],
    });
    useChatStore.getState().newChat();
    expect(useChatStore.getState().activeSessionId).not.toBe(first);
    expect(useChatStore.getState().sessions).toHaveLength(3);
    expect(useChatStore.getState().focusSignal).toBe(2);
  });
});

it("keeps the active chat without allowing the cache to grow past eight", () => {
  useChatStore.setState({ activeSessionId: "0" });
  const entries = Array.from({ length: 12 }, () => ({ stop: vi.fn() }));
  try {
    entries.forEach((chat, i) => {
      touchChat(String(i), chat as unknown as Parameters<typeof touchChat>[1]);
    });
    expect([...chats.keys()]).toEqual([
      "0",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
      "11",
    ]);
    expect(entries[0].stop).not.toHaveBeenCalled();
    expect(entries[1].stop).toHaveBeenCalledOnce();
    expect(entries[11].stop).not.toHaveBeenCalled();
  } finally {
    chats.clear();
    useChatStore.setState({ activeSessionId: null });
  }
});

describe("on-demand chat history", () => {
  const prior = { id: "saved", title: "New chat", createdAt: 1, updatedAt: 2 };

  beforeEach(() => {
    useChatStore.setState({ sessionsHydrated: false });
    vi.mocked(loadAll).mockResolvedValue({
      sessions: [prior],
      activeId: prior.id,
    });
  });

  it("shares reads and reuses an existing placeholder on ordinary open", async () => {
    const { hydrateSessions } = useChatStore.getState();
    await Promise.all([hydrateSessions(), hydrateSessions()]);
    await hydrateSessions();
    expect(loadAll).toHaveBeenCalledOnce();
    expect(useChatStore.getState().activeSessionId).toBe(prior.id);
    expect(saveSessionsList).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "preserves history on an explicit first new chat (already loading %s)",
    async (loading) => {
      const { hydrateSessions, newChat } = useChatStore.getState();
      if (loading) void hydrateSessions();
      newChat();
      expect(saveSessionsList).not.toHaveBeenCalled();
      await hydrateSessions();
      expect(loadAll).toHaveBeenCalledOnce();
      const { sessions, activeSessionId } = useChatStore.getState();
      expect(activeSessionId).not.toBe(prior.id);
      expect(sessions).toEqual([
        expect.objectContaining({ id: activeSessionId }),
        prior,
      ]);
      expect(saveSessionsList).toHaveBeenCalledExactlyOnceWith(sessions);
    },
  );

  it("selects and persists a replacement when the last chat is deleted", async () => {
    const { hydrateSessions, deleteSession } = useChatStore.getState();
    await hydrateSessions();
    deleteSession(prior.id);
    const { sessions, activeSessionId } = useChatStore.getState();
    expect(activeSessionId).not.toBe(prior.id);
    expect(sessions).toEqual([
      expect.objectContaining({ id: activeSessionId }),
    ]);
    expect(saveSessionsList).toHaveBeenCalledExactlyOnceWith(sessions);
  });

  it("does not overwrite unreadable history and retries", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(loadAll).mockRejectedValueOnce(new Error("unavailable"));
      const { hydrateSessions } = useChatStore.getState();
      await hydrateSessions(true);
      expect(useChatStore.getState().sessionsHydrated).toBe(false);
      expect(saveSessionsList).not.toHaveBeenCalled();
      await hydrateSessions();
      expect(useChatStore.getState().activeSessionId).toBe(prior.id);
    } finally {
      log.mockRestore();
    }
  });
});
