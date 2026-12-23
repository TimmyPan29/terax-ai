// Allow the pointer to cross the gap between a link and its floating panel.
export function createReferenceHover(dismiss: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  const cancel = () => clearTimeout(timer);
  const reset = () => {
    cancel();
    active = false;
  };
  const close = () => {
    cancel();
    if (active) dismiss();
    active = false;
  };
  return {
    enter(open: () => boolean) {
      close();
      timer = setTimeout(() => {
        active = open();
      }, 300);
    },
    leave() {
      cancel();
      if (active) timer = setTimeout(close, 180);
    },
    keep: cancel,
    close,
    reset,
  };
}

export function hoverPlacement(
  top: number,
  bottom: number,
  height: number,
  preferred: number,
) {
  const above = top - 16;
  const below = height - bottom - 16;
  const useBelow = below >= preferred || below >= above;
  const panelHeight = Math.min(preferred, useBelow ? below : above);
  if (panelHeight < 80) return null;
  return {
    y: useBelow ? bottom + 8 : top - panelHeight - 8,
    height: panelHeight,
  };
}

// A margin target can be an equation number on the right or the start of a
// citation on the left. Keep it in view even when the page is wider than the panel.
export function referenceScrollLeft(
  pageWidth: number,
  panelWidth: number,
  targetX: number,
) {
  const overflow = Math.max(0, pageWidth - panelWidth);
  const inset = Math.min(30, panelWidth / 4);
  let left = targetX - inset;
  if (targetX <= pageWidth * 0.22) {
    left = Math.min(overflow / 2, left);
  } else if (targetX >= pageWidth * 0.78) {
    left = Math.max(overflow / 2, targetX - panelWidth + 2 * inset);
  }
  return Math.round(Math.max(0, Math.min(overflow, left)));
}
