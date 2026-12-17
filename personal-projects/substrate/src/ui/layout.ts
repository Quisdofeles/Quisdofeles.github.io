// Frame geometry. Placeholder values: change these to restyle the frame.
// All values are CSS pixels per monitor.
export const FRAME = {
  top: 36,
  bottom: 36,
  left: 20,
  right: 20,
};

/** Widget slots in the frame. The bottom-right corner holds the controls. */
export const SLOTS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center"] as const;
export type SlotId = (typeof SLOTS)[number];

export const SLOT_NAMES: Record<SlotId, string> = {
  "top-left": "Top left",
  "top-center": "Top centre",
  "top-right": "Top right",
  "bottom-left": "Bottom left",
  "bottom-center": "Bottom centre",
};

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The viewport inside one monitor area (CSS px, window coordinates). */
export function viewportOf(area: Rect): Rect {
  return {
    x: area.x + FRAME.left,
    y: area.y + FRAME.top,
    width: Math.max(1, area.width - FRAME.left - FRAME.right),
    height: Math.max(1, area.height - FRAME.top - FRAME.bottom),
  };
}

export function union(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x, y, width: right - x, height: bottom - y };
}
