import { beforeEach, describe, expect, it, vi } from "vitest";
import { type CompletionDeps, requestCompletion } from "./provider";

const { buildLanguageModel, generateText } = vi.hoisted(() => ({
  buildLanguageModel: vi.fn(),
  generateText: vi.fn(),
}));
vi.mock("@/modules/ai/lib/agent", () => ({ buildLanguageModel }));
vi.mock("ai", () => ({ generateText }));

const request = {
  prefix: "function sum() {",
  suffix: "}",
  language: "javascript",
  filename: "index.js",
  indentUnit: "  ",
};
const deps: CompletionDeps = {
  provider: "openai",
  modelId: "gpt-4o-mini",
  apiKey: "test-key",
  lmstudioBaseURL: "",
};

describe("on-demand inline completion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("skips a request cancelled while the editor was loading", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await requestCompletion(request, deps, controller.signal)).toBe("");
    expect(buildLanguageModel).not.toHaveBeenCalled();
    expect(generateText).not.toHaveBeenCalled();
  });

  it("does not send a stale request after resolving the model", async () => {
    const controller = new AbortController();
    buildLanguageModel.mockImplementationOnce(() => controller.abort());
    expect(await requestCompletion(request, deps, controller.signal)).toBe("");
    expect(buildLanguageModel).toHaveBeenCalledOnce();
    expect(generateText).not.toHaveBeenCalled();
  });

  it("uses the current provider key and forwards the abort signal", async () => {
    const signal = new AbortController().signal;
    buildLanguageModel.mockResolvedValueOnce("model");
    generateText.mockResolvedValueOnce({ text: "<|cursor|>return 1;" });
    expect(await requestCompletion(request, deps, signal)).toBe("return 1;");
    expect(buildLanguageModel).toHaveBeenCalledWith(
      "openai",
      expect.objectContaining({ openai: "test-key" }),
      deps.modelId,
      expect.any(Object),
    );
    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({ abortSignal: signal, model: "model" }),
    );
  });
});
