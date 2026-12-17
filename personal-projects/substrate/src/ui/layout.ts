// Frame geometry, in CSS pixels per monitor.
// The media fills the whole screen; the frame is two glass strips floating over it,
// inset from the edges of the monitor's work area (the part the taskbar doesn't cover).
export const FRAME = {
  /** Gap between a strip and the screen edge. */
  inset: 12,
  /** Height of each strip. */
  bar: 34,
  /** Padding inside a strip. */
  pad: 16,
};

/** Widget slots in the frame. The bottom-right corner holds the controls. */
export const SLOTS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center"] as const;
export type SlotId = (typeof SLOTS)[number];

export const SLOT_NAMES: Record<SlotId, string> = {
  "top-left": "top left",
  "top-center": "top centre",
  "top-right": "top right",
  "bottom-left": "bottom left",
  "bottom-center": "bottom centre",
};

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
