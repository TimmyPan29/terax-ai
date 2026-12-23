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
