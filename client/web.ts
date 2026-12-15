import { Platform } from "react-native";

// This plugin typechecks without the DOM library. Declare only what this module uses.
interface KeyEventLike {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  target: { tagName?: string; isContentEditable?: boolean } | null;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation?(): void;
}
interface PopoverSentinelElement {
  setAttribute(name: string, value: string): void;
  style: { cssText: string };
  showPopover?(): void;
  hidePopover?(): void;
  remove(): void;
}
interface WheelEventLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  pageX: number;
  pageY: number;
  preventDefault(): void;
}
type KeyListener = (event: KeyEventLike) => void;
type WheelListener = (event: WheelEventLike) => void;
declare const document:
  | {
      createElement(tagName: string): PopoverSentinelElement;
      body: { appendChild(node: PopoverSentinelElement): unknown } | null;
    }
  | undefined;
declare const window: {
  addEventListener(type: "keydown" | "keyup", listener: KeyListener, capture: boolean): void;
  addEventListener(type: "wheel", listener: WheelListener, options: { passive: boolean }): void;
  removeEventListener(type: "keydown" | "keyup", listener: KeyListener, capture: boolean): void;
  removeEventListener(type: "wheel", listener: WheelListener): void;
};

const isWeb = () => Platform.OS === "web" && typeof window !== "undefined";

export type ZoomKey = "in" | "out" | "reset";

export interface ViewerKeyHandlers {
  /** Left arrow is -1, Right arrow is 1. */
  onStep(delta: -1 | 1): void;
  onEscape(): void;
  /** `+`/`=` is "in", `-` is "out", `0` is "reset". */
  onZoom(key: ZoomKey): void;
}

function zoomKey(key: string): ZoomKey | null {
  if (key === "+" || key === "=") return "in";
  if (key === "-" || key === "_") return "out";
  if (key === "0") return "reset";
  return null;
}

const ESCAPE_KEYUP_GRACE_MS = 300;
const SENTINEL_STYLE =
  "position:fixed;top:0;left:0;width:0;height:0;margin:0;padding:0;border:0;opacity:0;background:transparent;pointer-events:none;overflow:hidden;";

let cancelPendingTeardown: (() => void) | null = null;

function mountEscapeShield(): () => void {
  if (!isWeb() || typeof document === "undefined" || !document.body) return () => {};
  const el = document.createElement("div");
  el.setAttribute("popover", "manual");
  el.setAttribute("aria-hidden", "true");
  el.style.cssText = SENTINEL_STYLE;
  document.body.appendChild(el);
  try {
    el.showPopover?.();
  } catch {}
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    try {
      el.hidePopover?.();
    } catch {}
    el.remove();
  };
}

/**
 * Keyboard shortcuts of the open viewer. Web only: native has no hardware keys to listen for here,
 * so it returns a no-op.
 *
 * Escape is taken in the capture phase, on key down and key up, and shielded with a `:popover-open`
 * manual popover sentinel so Paseo's global capture-phase shortcut engine does not cancel the card
 * section behind the viewer.
 */
export function subscribeViewerKeys(handlers: ViewerKeyHandlers): () => void {
  if (!isWeb()) return () => {};
  const removeShield = mountEscapeShield();
  cancelPendingTeardown?.();
  cancelPendingTeardown = null;

  let closingByEscape = false;
  let disposed = false;

  const down: KeyListener = (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      if (!event.repeat) {
        closingByEscape = true;
        handlers.onEscape();
      }
      return;
    }
    if (event.defaultPrevented) return;
    const tag = event.target?.tagName?.toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "VIDEO") return;
    if (event.target?.isContentEditable) return;
    const zoom = zoomKey(event.key);
    if (zoom) {
      event.preventDefault();
      handlers.onZoom(zoom);
      return;
    }
    if (event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    handlers.onStep(event.key === "ArrowLeft" ? -1 : 1);
  };
  const up: KeyListener = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    closingByEscape = false;
  };
  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
  return () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);

    if (!closingByEscape) {
      removeShield();
      return;
    }

    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const suppressEscapeUp: KeyListener = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      finishTeardown();
    };
    const finishTeardown = () => {
      if (finished) return;
      finished = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      window.removeEventListener("keyup", suppressEscapeUp, true);
      if (cancelPendingTeardown === finishTeardown) {
        cancelPendingTeardown = null;
      }
      removeShield();
    };

    cancelPendingTeardown = finishTeardown;
    window.addEventListener("keyup", suppressEscapeUp, true);
    timer = setTimeout(finishTeardown, ESCAPE_KEYUP_GRACE_MS);
  };
}

const WHEEL_LINE_PX = 16;

/**
 * Calls `onZoom(factor, pageX, pageY)` for the mouse wheel and for a trackpad pinch, which browsers
 * report as a wheel event with `ctrlKey`. Sideways wheel moves are left alone. Web only.
 */
export function bindWheelZoom(
  onZoom: (factor: number, pageX: number, pageY: number) => void,
): () => void {
  if (!isWeb()) return () => {};
  const listener: WheelListener = (event) => {
    const pinch = event.ctrlKey;
    if (!pinch && Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
    if (event.deltaY === 0) return;
    event.preventDefault();
    const delta = event.deltaMode === 1 ? event.deltaY * WHEEL_LINE_PX : event.deltaY;
    const factor = Math.exp(-delta * (pinch ? 0.01 : 0.002));
    onZoom(Math.min(2, Math.max(0.5, factor)), event.pageX, event.pageY);
  };
  window.addEventListener("wheel", listener, { passive: false });
  return () => window.removeEventListener("wheel", listener);
}
