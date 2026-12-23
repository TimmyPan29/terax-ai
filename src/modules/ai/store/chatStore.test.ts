import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadAll,
  loadMessages,
  saveActiveId,
  saveMessages,
  saveSessionsList,
} from "@/modules/ai/lib/sessions";
import {
  chats,
  flushPersist,
  seedMessages,
  touchChat,
  useChatStore,
} from "@/modules/ai/store/chatStore";

vi.mock("@/modules/ai/lib/sessions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ai/lib/sessions")>()),
  deleteSessionData: vi.fn(),
  loadAll: vi.fn(),
  loadMessages: vi.fn(async () => null),
  saveSessionsList: vi.fn(),
  saveActiveId: vi.fn(),
  saveMessages: vi.fn(async () => {}),
}));

vi.mock("@/modules/ai/lib/todos", () => ({ deleteTodos: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadMessages).mockReset().mockResolvedValue(null);
  seedMessages.clear();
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

describe("lazy message loading", () => {
  const sessions = ["first", "second", "third"].map((id) => ({
    id,
    title: id,
    createdAt: 1,
    updatedAt: 2,
  }));
  const messages = [{ id: "msg", role: "user" as const, parts: [] }];

  beforeEach(() => {
    useChatStore.setState({ sessions, activeSessionId: "first" });
  });

  it("shares an in-flight read and drops a late reply after a faster selection", async () => {
    let finish!: (data: typeof messages) => void;
    const delayed = new Promise<typeof messages>((resolve) => {
      finish = resolve;
    });
    vi.mocked(loadMessages)
      .mockReturnValueOnce(delayed)
      .mockResolvedValueOnce(messages);
    const { switchSession } = useChatStore.getState();
    switchSession("second");
    switchSession("second");
    expect(loadMessages).toHaveBeenCalledOnce();
    switchSession("third");
    await Promise.resolve();
    finish(messages);
    await delayed;
    expect(useChatStore.getState().activeSessionId).toBe("third");
    expect([...seedMessages]).toEqual([["third", messages]]);
    expect(saveActiveId).toHaveBeenCalledExactlyOnceWith("third");
  });

  it.each(["new", "delete", "stay"])(
    "ignores a stale reply after %s",
    async (action) => {
      vi.mocked(loadMessages).mockResolvedValueOnce(messages);
      const { switchSession, deleteSession, newSession } =
        useChatStore.getState();
      switchSession("second");
      if (action === "delete") deleteSession("second");
      if (action === "new") newSession();
      if (action === "stay") switchSession("first");
      const selected = useChatStore.getState().activeSessionId;
      await Promise.resolve();
      expect(useChatStore.getState().activeSessionId).toBe(selected);
      expect(seedMessages.size).toBe(0);
    },
  );

  it("loads the next chat before mounting it when the active chat is deleted", async () => {
    vi.mocked(loadMessages).mockResolvedValueOnce(messages);
    useChatStore.getState().deleteSession("first");
    expect(useChatStore.getState().activeSessionId).not.toBe("second");
    await Promise.resolve();
    expect(loadMessages).toHaveBeenCalledExactlyOnceWith("second");
    expect(seedMessages.get("second")).toEqual(messages);
    expect(useChatStore.getState().activeSessionId).toBe("second");
  });

  it("skips unchanged snapshots but writes edits and clearing a chat", () => {
    const chat = { messages } as unknown as Parameters<typeof touchChat>[1];
    const { persistMessages } = useChatStore.getState();
    touchChat("first", chat);
    try {
      persistMessages("first", messages);
      flushPersist("first");
      expect(saveMessages).not.toHaveBeenCalled();

      const next = [...messages, { ...messages[0], id: "next" }];
      persistMessages("first", next);
      flushPersist("first");
      touchChat("first", chat);
      persistMessages("first", next);
      flushPersist("first");
      expect(saveMessages).toHaveBeenCalledExactlyOnceWith("first", next);

      persistMessages("first", []);
      flushPersist("first");
      expect(saveMessages).toHaveBeenLastCalledWith("first", []);
      expect(saveMessages).toHaveBeenCalledTimes(2);
    } finally {
      chats.clear();
    }
  });

  it("allows retrying an unchanged edit after a failed write", async () => {
    const chat = { messages: [] } as unknown as Parameters<typeof touchChat>[1];
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { persistMessages } = useChatStore.getState();
    try {
      touchChat("first", chat);
      vi.mocked(saveMessages).mockRejectedValueOnce(new Error("offline"));
      persistMessages("first", messages);
      flushPersist("first");
      await Promise.resolve();
      touchChat("first", chat);
      persistMessages("first", messages);
      flushPersist("first");
      expect(saveMessages).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
      chats.clear();
    }
  });

  it("drops pending and late writes for a deleted session", () => {
    const { persistMessages, deleteSession } = useChatStore.getState();
    persistMessages("second", messages);
    deleteSession("second");
    persistMessages("second", messages);
    flushPersist("second");
    expect(saveMessages).not.toHaveBeenCalled();
  });

  it("keeps the next selection valid if two chats are removed before loading", async () => {
    vi.mocked(loadMessages)
      .mockResolvedValueOnce(messages)
      .mockResolvedValueOnce(messages);
    const { deleteSession } = useChatStore.getState();
    deleteSession("first");
    deleteSession("second");
    await Promise.resolve();
    expect(useChatStore.getState().activeSessionId).toBe("third");
    expect([...seedMessages]).toEqual([["third", messages]]);
  });

  it("keeps unreadable messages intact when selecting a replacement", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(loadMessages).mockRejectedValueOnce(new Error("offline"));
      useChatStore.getState().deleteSession("first");
      await Promise.resolve();
      const state = useChatStore.getState();
      expect(state.sessions).toEqual([
        expect.objectContaining({ id: state.activeSessionId }),
        ...sessions.slice(1),
      ]);
      expect(saveMessages).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("loads saved messages even when the session is titled New chat", async () => {
    vi.mocked(loadAll).mockResolvedValueOnce({
      sessions: [{ ...sessions[0], title: "New chat" }],
      activeId: "first",
    });
    vi.mocked(loadMessages).mockResolvedValueOnce(messages);
    useChatStore.setState({
      sessionsHydrated: false,
      activeSessionId: null,
      sessions: [],
    });
    await useChatStore.getState().hydrateSessions();
    expect(seedMessages.get("first")).toEqual(messages);
  });
});
