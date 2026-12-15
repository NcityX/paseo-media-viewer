// Zoom and pan arithmetic for the image viewer. Points and pans are measured from the centre of the
// viewport, so an untouched image is { scale: 1, x: 0, y: 0 }.

export const MIN_SCALE = 1;
export const MAX_SCALE = 5;
/** Scale a double tap and the zoom button go to. */
export const DOUBLE_TAP_SCALE = 2.5;
/** Above this the image counts as zoomed: one finger pans it and the pager stops swiping. */
export const ZOOMED_ABOVE = 1.02;
/** A gesture that ends below this snaps back to the fitted size. */
export const SNAP_BELOW = 1.05;

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Transform {
  scale: number;
  x: number;
  y: number;
}

export const IDENTITY: Transform = { scale: 1, x: 0, y: 0 };

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_SCALE;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** Size of an image of `ratio` (width / height) fitted inside the viewport. */
export function fitSize(viewport: Size, ratio: number | null): Size {
  if (!ratio || ratio <= 0 || viewport.width <= 0 || viewport.height <= 0) return viewport;
  const width = Math.min(viewport.width, viewport.height * ratio);
  return { width, height: width / ratio };
}

/** Keeps the scaled image over the viewport: no pan on an axis where it still fits. */
export function clampPan(transform: Transform, viewport: Size, fit: Size): Transform {
  const maxX = Math.max(0, (fit.width * transform.scale - viewport.width) / 2);
  const maxY = Math.max(0, (fit.height * transform.scale - viewport.height) / 2);
  const within = (value: number, max: number) => (max === 0 ? 0 : Math.min(max, Math.max(-max, value)));
  return { scale: transform.scale, x: within(transform.x, maxX), y: within(transform.y, maxY) };
}

/** Changes the scale while the image point under `focal` stays under it. */
export function zoomAt(transform: Transform, nextScale: number, focal: Point): Transform {
  const scale = clampScale(nextScale);
  const k = scale / transform.scale;
  return {
    scale,
    x: focal.x - (focal.x - transform.x) * k,
    y: focal.y - (focal.y - transform.y) * k,
  };
}

export function isZoomed(transform: Transform): boolean {
  return transform.scale > ZOOMED_ABOVE;
}
