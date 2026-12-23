import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createReferenceHover,
  hoverPlacement,
  referenceScrollLeft,
} from "./pdfHover";

afterEach(() => {
  vi.useRealTimers();
});

describe("PDF reference hover", () => {
  it("skips brief visits and cancels pending work on dismissal", () => {
    vi.useFakeTimers();
    const open = vi.fn(() => true);
    const hover = createReferenceHover(vi.fn());
    hover.enter(open);
    vi.advanceTimersByTime(200);
    hover.leave();
    hover.enter(open);
    hover.reset();
    vi.runAllTimers();
    expect(open).not.toHaveBeenCalled();
  });

  it("allows crossing into the panel, then dismisses it on exit", () => {
    vi.useFakeTimers();
    const dismiss = vi.fn();
    const hover = createReferenceHover(dismiss);
    hover.enter(() => true);
    vi.advanceTimersByTime(300);
    hover.leave();
    vi.advanceTimersByTime(100);
    hover.keep();
    vi.runAllTimers();
    expect(dismiss).not.toHaveBeenCalled();
    hover.leave();
    vi.runAllTimers();
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it("leaves a manual preview alone when hover cannot open", () => {
    vi.useFakeTimers();
    const dismiss = vi.fn();
    const hover = createReferenceHover(dismiss);
    hover.enter(() => false);
    vi.runAllTimers();
    hover.close();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("keeps the link clickable even when the panel needs to shrink", () => {
    expect(hoverPlacement(20, 40, 600, 380)).toEqual({ y: 48, height: 380 });
    expect(hoverPlacement(500, 520, 600, 380)).toEqual({ y: 112, height: 380 });
    expect(hoverPlacement(200, 220, 450, 380)).toEqual({ y: 228, height: 214 });
    expect(hoverPlacement(50, 70, 120, 380)).toBeNull();
  });
});

describe("horizontal reference placement", () => {
  it("keeps a left-aligned equation or citation visible at normal and high zoom", () => {
    expect(referenceScrollLeft(982, 560, 132)).toBe(102);
    expect(referenceScrollLeft(1964, 560, 264)).toBe(234);
  });

  it("leaves space for a right-margin equation number", () => {
    expect(referenceScrollLeft(982, 560, 850)).toBe(350);
    expect(referenceScrollLeft(982, 840, 780)).toBe(71);
  });

  it("clamps to the page and keeps interior column anchors left aligned", () => {
    expect(referenceScrollLeft(500, 560, 220)).toBe(0);
    expect(referenceScrollLeft(982, 560, 0)).toBe(0);
    expect(referenceScrollLeft(982, 560, 982)).toBe(422);
    expect(referenceScrollLeft(982, 560, 410)).toBe(380);
  });
});
