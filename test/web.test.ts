import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import type * as WebModule from "../client/web";

interface MockListenerEntry {
  type: string;
  listener: (event: any) => void;
  options: unknown;
}

interface MockSentinel {
  tagName: string;
  attrs: Record<string, string>;
  style: { cssText: string };
  inBody: boolean;
  popoverOpen: boolean;
  showCalls: number;
  hideCalls: number;
  removeCalls: number;
  setAttribute(name: string, value: string): void;
  showPopover(): void;
  hidePopover(): void;
  remove(): void;
}

function createMockEnvironment() {
  const listeners: MockListenerEntry[] = [];
  const bodyChildren: MockSentinel[] = [];

  const mockWindow = {
    addEventListener(type: string, listener: (event: any) => void, options: unknown) {
      listeners.push({ type, listener, options });
    },
    removeEventListener(type: string, listener: (event: any) => void, options?: unknown) {
      for (let i = listeners.length - 1; i >= 0; i -= 1) {
        const entry = listeners[i];
        if (entry.type === type && entry.listener === listener && entry.options === options) {
          listeners.splice(i, 1);
        }
      }
    },
  };

  const mockDocument = {
    createElement(tagName: string): MockSentinel {
      const el: MockSentinel = {
        tagName,
        attrs: {},
        style: { cssText: "" },
        inBody: false,
        popoverOpen: false,
        showCalls: 0,
        hideCalls: 0,
        removeCalls: 0,
        setAttribute(name, value) {
          el.attrs[name] = value;
        },
        showPopover() {
          el.showCalls += 1;
          el.popoverOpen = true;
        },
        hidePopover() {
          el.hideCalls += 1;
          el.popoverOpen = false;
        },
        remove() {
          el.removeCalls += 1;
          el.inBody = false;
          const idx = bodyChildren.indexOf(el);
          if (idx !== -1) bodyChildren.splice(idx, 1);
        },
      };
      return el;
    },
    body: {
      appendChild(node: MockSentinel) {
        node.inBody = true;
        bodyChildren.push(node);
        return node;
      },
    },
  };

  const dispatchKey = (type: "keydown" | "keyup", overrides: Partial<Record<string, unknown>> = {}) => {
    let prevented = false;
    let stopped = false;
    let stoppedImmediate = false;
    const event = {
      key: "Escape",
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      defaultPrevented: false,
      target: null,
      preventDefault() {
        prevented = true;
        event.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      stopImmediatePropagation() {
        stoppedImmediate = true;
      },
      ...overrides,
    };
    const snapshot = listeners.filter((entry) => entry.type === type);
    for (const entry of snapshot) {
      entry.listener(event);
      if (stoppedImmediate) break;
    }
    return { prevented, stopped, stoppedImmediate };
  };

  return { mockWindow, mockDocument, listeners, bodyChildren, dispatchKey };
}

function loadWebModule(platformOS: "web" | "ios" = "web"): typeof WebModule {
  const mod = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = mod._load;
  const require = createRequire(import.meta.url);
  const resolved = require.resolve("../client/web");
  delete require.cache[resolved];
  mod._load = (request: string, parent: unknown, isMain: boolean) => {
    if (request === "react-native") {
      return { Platform: { OS: platformOS } };
    }
    return origLoad.call(Module, request, parent, isMain);
  };
  try {
    return require("../client/web") as typeof WebModule;
  } finally {
    mod._load = origLoad;
  }
}

function withGlobals(
  mockWindow: unknown,
  mockDocument: unknown,
  fn: () => void,
): void {
  const g = globalThis as Record<string, unknown>;
  const hadWindow = "window" in g;
  const hadDocument = "document" in g;
  const prevWindow = g.window;
  const prevDocument = g.document;
  g.window = mockWindow;
  g.document = mockDocument;
  try {
    fn();
  } finally {
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
    if (hadDocument) g.document = prevDocument;
    else delete g.document;
  }
}

test("mounts manual popover sentinel on subscribe and removes immediately on normal unsubscribe", () => {
  const env = createMockEnvironment();
  const { subscribeViewerKeys } = loadWebModule("web");

  withGlobals(env.mockWindow, env.mockDocument, () => {
    const unsub = subscribeViewerKeys({
      onStep() {},
      onEscape() {},
      onZoom() {},
    });

    assert.equal(env.bodyChildren.length, 1);
    const sentinel = env.bodyChildren[0];
    assert.equal(sentinel.tagName, "div");
    assert.equal(sentinel.attrs.popover, "manual");
    assert.equal(sentinel.attrs["aria-hidden"], "true");
    assert.equal(
      sentinel.style.cssText,
      "position:fixed;top:0;left:0;width:0;height:0;margin:0;padding:0;border:0;opacity:0;background:transparent;pointer-events:none;overflow:hidden;",
    );
    assert.equal(sentinel.showCalls, 1);
    assert.equal(sentinel.popoverOpen, true);
    assert.equal(env.listeners.length, 2);

    unsub();
    assert.equal(sentinel.hideCalls, 1);
    assert.equal(sentinel.popoverOpen, false);
    assert.equal(sentinel.removeCalls, 1);
    assert.equal(env.bodyChildren.length, 0);
    assert.equal(env.listeners.length, 0);
  });
});

test("Escape keydown suppresses propagation, calls onEscape, and keeps sentinel open until Escape keyup", () => {
  const env = createMockEnvironment();
  const { subscribeViewerKeys } = loadWebModule("web");

  withGlobals(env.mockWindow, env.mockDocument, () => {
    let escapeCount = 0;
    let unsub: (() => void) | undefined;
    unsub = subscribeViewerKeys({
      onStep() {},
      onEscape() {
        escapeCount += 1;
        unsub?.();
      },
      onZoom() {},
    });

    assert.equal(env.bodyChildren.length, 1);
    const sentinel = env.bodyChildren[0];

    const downRes = env.dispatchKey("keydown", { key: "Escape", repeat: false });
    assert.deepEqual(downRes, { prevented: true, stopped: true, stoppedImmediate: true });
    assert.equal(escapeCount, 1);

    // Unsubscribed synchronously inside onEscape, but sentinel stays open and one-shot keyup suppressor remains active.
    assert.equal(env.bodyChildren.length, 1);
    assert.equal(sentinel.popoverOpen, true);
    assert.equal(sentinel.hideCalls, 0);
    assert.equal(sentinel.removeCalls, 0);
    assert.equal(env.listeners.length, 1);
    assert.equal(env.listeners[0].type, "keyup");
    assert.equal(env.listeners[0].options, true);

    // Non-Escape keyup does not tear down the sentinel early.
    const otherUp = env.dispatchKey("keyup", { key: "Enter" });
    assert.deepEqual(otherUp, { prevented: false, stopped: false, stoppedImmediate: false });
    assert.equal(sentinel.popoverOpen, true);

    // Matching Escape keyup is suppressed and completes teardown.
    const escUp = env.dispatchKey("keyup", { key: "Escape" });
    assert.deepEqual(escUp, { prevented: true, stopped: true, stoppedImmediate: true });
    assert.equal(sentinel.hideCalls, 1);
    assert.equal(sentinel.popoverOpen, false);
    assert.equal(sentinel.removeCalls, 1);
    assert.equal(env.bodyChildren.length, 0);
    assert.equal(env.listeners.length, 0);
  });
});

test("Escape teardown cleans up sentinel and keyup suppressor after 300ms timeout if keyup never arrives", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const env = createMockEnvironment();
  const { subscribeViewerKeys } = loadWebModule("web");

  withGlobals(env.mockWindow, env.mockDocument, () => {
    let unsub: (() => void) | undefined;
    unsub = subscribeViewerKeys({
      onStep() {},
      onEscape() {
        unsub?.();
      },
      onZoom() {},
    });

    const sentinel = env.bodyChildren[0];
    env.dispatchKey("keydown", { key: "Escape" });

    assert.equal(sentinel.popoverOpen, true);
    assert.equal(env.listeners.length, 1);

    t.mock.timers.tick(299);
    assert.equal(sentinel.popoverOpen, true);
    assert.equal(sentinel.removeCalls, 0);
    assert.equal(env.listeners.length, 1);

    t.mock.timers.tick(1);
    assert.equal(sentinel.hideCalls, 1);
    assert.equal(sentinel.popoverOpen, false);
    assert.equal(sentinel.removeCalls, 1);
    assert.equal(env.bodyChildren.length, 0);
    assert.equal(env.listeners.length, 0);
  });
});

test("remounting before Escape keyup cancels previous teardown without disturbing new sentinel", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const env = createMockEnvironment();
  const { subscribeViewerKeys } = loadWebModule("web");

  withGlobals(env.mockWindow, env.mockDocument, () => {
    let unsub1: (() => void) | undefined;
    unsub1 = subscribeViewerKeys({
      onStep() {},
      onEscape() {
        unsub1?.();
      },
      onZoom() {},
    });
    const sentinel1 = env.bodyChildren[0];
    env.dispatchKey("keydown", { key: "Escape" });
    assert.equal(sentinel1.popoverOpen, true);

    const unsub2 = subscribeViewerKeys({
      onStep() {},
      onEscape() {},
      onZoom() {},
    });
    assert.equal(sentinel1.removeCalls, 1);
    assert.equal(env.bodyChildren.length, 1);
    const sentinel2 = env.bodyChildren[0];
    assert.notEqual(sentinel2, sentinel1);
    assert.equal(sentinel2.popoverOpen, true);

    t.mock.timers.tick(300);
    assert.equal(sentinel2.popoverOpen, true);
    assert.equal(sentinel2.removeCalls, 0);

    unsub2();
    assert.equal(sentinel2.removeCalls, 1);
    assert.equal(env.bodyChildren.length, 0);
  });
});

test("repeat Escape keydown suppresses propagation without re-invoking onEscape", () => {
  const env = createMockEnvironment();
  const { subscribeViewerKeys } = loadWebModule("web");

  withGlobals(env.mockWindow, env.mockDocument, () => {
    let escapeCount = 0;
    const unsub = subscribeViewerKeys({
      onStep() {},
      onEscape() {
        escapeCount += 1;
      },
      onZoom() {},
    });

    const res = env.dispatchKey("keydown", { key: "Escape", repeat: true });
    assert.deepEqual(res, { prevented: true, stopped: true, stoppedImmediate: true });
    assert.equal(escapeCount, 0);

    unsub();
    assert.equal(env.bodyChildren.length, 0);
  });
});

test("native platform returns no-op without touching window or document", () => {
  const env = createMockEnvironment();
  const { subscribeViewerKeys } = loadWebModule("ios");

  withGlobals(env.mockWindow, env.mockDocument, () => {
    const unsub = subscribeViewerKeys({
      onStep() {},
      onEscape() {},
      onZoom() {},
    });
    assert.equal(env.bodyChildren.length, 0);
    assert.equal(env.listeners.length, 0);
    unsub();
  });
});
