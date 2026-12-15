import { type MutableRefObject, type ReactNode, useEffect, useMemo, useRef } from "react";
import {
  Animated,
  type GestureResponderEvent,
  PanResponder,
  Platform,
  View,
  type ViewStyle,
} from "react-native";
import {
  DOUBLE_TAP_SCALE,
  IDENTITY,
  type Point,
  SNAP_BELOW,
  type Transform,
  clampPan,
  clampScale,
  fitSize,
  isZoomed,
  zoomAt,
} from "../shared/zoom";

/** Lets the top bar, the keyboard and the mouse wheel drive the zoom of the slide on screen. */
export interface ZoomApi {
  reset(): void;
  /** Fitted size <-> the double-tap scale. */
  toggle(): void;
  /** Multiplies the scale, towards a window point when given, else towards the centre. */
  zoomBy(factor: number, pageX?: number, pageY?: number): void;
}

interface ZoomStageProps {
  width: number;
  height: number;
  /** Width / height of the image, or null while unknown. */
  ratio: number | null;
  /** This is the slide on screen. An inactive stage resets and ignores gestures. */
  active: boolean;
  /** True while pinching or zoomed in: the pager must not swipe. */
  onLockChange(locked: boolean): void;
  onScaleChange(scale: number): void;
  onSingleTap(): void;
  apiRef: MutableRefObject<ZoomApi | null>;
  children: ReactNode;
}

const DOUBLE_TAP_MS = 280;
const TAP_MAX_MS = 300;
const TAP_SLOP = 10;
const DOUBLE_TAP_SLOP = 32;
const SNAP_MS = 160;

// On web a responder is the only way to see a mouse click, and it cannot block the browser's own
// scrolling anyway. On native the stage stays out of one-finger touches at the fitted size, so the
// pager swipes natively, and taps are read from the raw touch events instead.
const TAPS_FROM_RESPONDER = Platform.OS === "web";

function pointsOf(event: GestureResponderEvent): Point[] {
  const touches = event.nativeEvent.touches;
  if (touches && touches.length > 0) return touches.map((t) => ({ x: t.pageX, y: t.pageY }));
  return [{ x: event.nativeEvent.pageX, y: event.nativeEvent.pageY }];
}

function touchCount(event: GestureResponderEvent): number {
  return event.nativeEvent.touches?.length ?? 0;
}

function centroid(points: Point[]): Point {
  let x = 0;
  let y = 0;
  for (const point of points) {
    x += point.x;
    y += point.y;
  }
  return { x: x / points.length, y: y / points.length };
}

function spread(points: Point[]): number {
  const [a, b] = points;
  return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
}

/**
 * Pinch, pan, double-tap and single-tap surface around one image. The children are drawn at
 * `width` x `height` and moved with a translate + scale transform.
 */
export function ZoomStage(props: ZoomStageProps) {
  const { width, height, ratio, active, apiRef, children } = props;
  const latest = useRef(props);
  latest.current = props;

  const viewRef = useRef<View>(null);
  const scale = useRef(new Animated.Value(1)).current;
  const tx = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(0)).current;

  const core = useMemo(() => {
    let transform: Transform = IDENTITY;
    let running: Animated.CompositeAnimation | null = null;
    let locked = false;
    let reported = 1;
    let pinching = false;
    // Window position of the stage's top-left corner.
    let origin: Point = { x: 0, y: 0 };
    // Fingers of the gesture in progress, as of the last event.
    const gesture = { count: 0, spread: 0, cx: 0, cy: 0 };
    // Candidate tap: one finger, little movement, short.
    const tap = { live: false, x: 0, y: 0, at: 0, travel: 0 };
    let lastTap = { at: 0, x: 0, y: 0 };
    let tapTimer: ReturnType<typeof setTimeout> | null = null;

    const viewport = () => ({ width: latest.current.width, height: latest.current.height });

    const apply = (next: Transform, animated: boolean) => {
      const size = viewport();
      const clamped = clampPan(
        { ...next, scale: clampScale(next.scale) },
        size,
        fitSize(size, latest.current.ratio),
      );
      transform = clamped;
      running?.stop();
      running = null;
      if (!animated) {
        scale.setValue(clamped.scale);
        tx.setValue(clamped.x);
        ty.setValue(clamped.y);
        return;
      }
      const to = (value: Animated.Value, toValue: number) =>
        Animated.timing(value, { toValue, duration: SNAP_MS, useNativeDriver: false });
      running = Animated.parallel([to(scale, clamped.scale), to(tx, clamped.x), to(ty, clamped.y)]);
      running.start();
    };

    const syncLock = () => {
      const next = pinching || isZoomed(transform);
      if (next === locked) return;
      locked = next;
      latest.current.onLockChange(next);
    };

    const reportScale = () => {
      const next = Math.round(transform.scale * 100) / 100;
      if (next === reported) return;
      reported = next;
      latest.current.onScaleChange(next);
    };

    const settle = (next: Transform, animated: boolean) => {
      apply(next, animated);
      syncLock();
      reportScale();
    };

    const measure = (then?: () => void) => {
      const view = viewRef.current;
      if (!view) {
        then?.();
        return;
      }
      view.measureInWindow((x, y) => {
        if (Number.isFinite(x) && Number.isFinite(y)) origin = { x, y };
        then?.();
      });
    };

    const focalOf = (pageX: number, pageY: number): Point => {
      const size = viewport();
      return { x: pageX - origin.x - size.width / 2, y: pageY - origin.y - size.height / 2 };
    };

    const rebase = (points: Point[]) => {
      const centre = centroid(points);
      gesture.count = points.length;
      gesture.spread = spread(points);
      gesture.cx = centre.x;
      gesture.cy = centre.y;
    };

    const clearTapTimer = () => {
      if (tapTimer) clearTimeout(tapTimer);
      tapTimer = null;
    };

    const tapStart = (points: Point[]) => {
      const first = points[0];
      tap.live = points.length === 1 && first !== undefined;
      if (!first) return;
      tap.x = first.x;
      tap.y = first.y;
      tap.at = Date.now();
      tap.travel = 0;
    };

    const tapMove = (points: Point[]) => {
      const first = points[0];
      if (!tap.live || !first) return;
      if (points.length > 1) {
        tap.live = false;
        return;
      }
      tap.travel = Math.max(tap.travel, Math.hypot(first.x - tap.x, first.y - tap.y));
      if (tap.travel > TAP_SLOP) tap.live = false;
    };

    const tapEnd = () => {
      if (!tap.live) return;
      tap.live = false;
      const now = Date.now();
      if (now - tap.at > TAP_MAX_MS) return;
      const again =
        now - lastTap.at <= DOUBLE_TAP_MS &&
        Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) <= DOUBLE_TAP_SLOP;
      if (again) {
        clearTapTimer();
        lastTap = { at: 0, x: 0, y: 0 };
        settle(
          isZoomed(transform) ? IDENTITY : zoomAt(transform, DOUBLE_TAP_SCALE, focalOf(tap.x, tap.y)),
          true,
        );
        return;
      }
      lastTap = { at: now, x: tap.x, y: tap.y };
      clearTapTimer();
      // A single tap waits out the double-tap window before it counts.
      tapTimer = setTimeout(() => {
        tapTimer = null;
        latest.current.onSingleTap();
      }, DOUBLE_TAP_MS);
    };

    const finish = () => {
      pinching = false;
      gesture.count = 0;
      settle(transform.scale < SNAP_BELOW ? IDENTITY : transform, true);
    };

    const wantsGesture = (event: GestureResponderEvent) =>
      latest.current.active && (touchCount(event) >= 2 || isZoomed(transform));

    const responder = PanResponder.create({
      onStartShouldSetPanResponder: () => TAPS_FROM_RESPONDER && latest.current.active,
      onStartShouldSetPanResponderCapture: wantsGesture,
      onMoveShouldSetPanResponder: wantsGesture,
      onMoveShouldSetPanResponderCapture: wantsGesture,
      // A pinch or a zoomed image keeps the touch; otherwise the pager may take it to swipe.
      onPanResponderTerminationRequest: () => !locked,
      onShouldBlockNativeResponder: () => locked,
      onPanResponderGrant: (event) => {
        running?.stop();
        running = null;
        measure();
        const points = pointsOf(event);
        rebase(points);
        if (TAPS_FROM_RESPONDER) tapStart(points);
        pinching = points.length >= 2;
        syncLock();
      },
      onPanResponderMove: (event) => {
        const points = pointsOf(event);
        if (TAPS_FROM_RESPONDER) tapMove(points);
        // A finger landed or lifted: restart from here so nothing jumps. This is also where a late
        // second finger turns a touch into a pinch.
        if (points.length !== gesture.count) {
          rebase(points);
          if (points.length >= 2 && !pinching) {
            pinching = true;
            syncLock();
          }
          return;
        }
        const centre = centroid(points);
        const dx = centre.x - gesture.cx;
        const dy = centre.y - gesture.cy;
        if (points.length >= 2) {
          const distance = spread(points);
          let next = transform;
          if (gesture.spread > 0 && distance > 0) {
            next = zoomAt(next, next.scale * (distance / gesture.spread), focalOf(centre.x, centre.y));
          }
          apply({ scale: next.scale, x: next.x + dx, y: next.y + dy }, false);
          gesture.spread = distance;
        } else if (isZoomed(transform)) {
          apply({ scale: transform.scale, x: transform.x + dx, y: transform.y + dy }, false);
        }
        gesture.cx = centre.x;
        gesture.cy = centre.y;
      },
      onPanResponderRelease: () => {
        finish();
        if (TAPS_FROM_RESPONDER) tapEnd();
      },
      onPanResponderTerminate: () => {
        tap.live = false;
        finish();
      },
    });

    // Raw touch events reach the stage whether or not it holds the responder.
    const rawTouch = TAPS_FROM_RESPONDER
      ? {}
      : {
          onTouchStart: (event: GestureResponderEvent) => {
            if (!latest.current.active) return;
            if (touchCount(event) === 1) measure();
            tapStart(pointsOf(event));
          },
          onTouchMove: (event: GestureResponderEvent) => tapMove(pointsOf(event)),
          onTouchEnd: (event: GestureResponderEvent) => {
            if (touchCount(event) === 0) tapEnd();
          },
          onTouchCancel: () => {
            tap.live = false;
          },
        };

    const api: ZoomApi = {
      reset: () => settle(IDENTITY, true),
      toggle: () =>
        settle(isZoomed(transform) ? IDENTITY : zoomAt(transform, DOUBLE_TAP_SCALE, { x: 0, y: 0 }), true),
      zoomBy: (factor, pageX, pageY) => {
        const zoom = (focal: Point, animated: boolean) => {
          const next = zoomAt(transform, transform.scale * factor, focal);
          settle(next.scale < SNAP_BELOW && factor < 1 ? IDENTITY : next, animated);
        };
        if (pageX === undefined || pageY === undefined) {
          zoom({ x: 0, y: 0 }, true);
          return;
        }
        // The slide may have been measured while it was still off screen, so measure again first.
        measure(() => zoom(focalOf(pageX, pageY), false));
      },
    };

    return {
      api,
      handlers: { ...responder.panHandlers, ...rawTouch },
      measure: () => measure(),
      reclamp: () => settle(transform, false),
      dispose: () => {
        clearTapTimer();
        running?.stop();
      },
      deactivate: () => {
        clearTapTimer();
        pinching = false;
        tap.live = false;
        lastTap = { at: 0, x: 0, y: 0 };
        settle(IDENTITY, false);
      },
    };
    // The stage lives as long as its slide; live values are read through `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => core.dispose, [core]);

  // The slide on screen owns the zoom controls; one that leaves the screen goes back to fitted.
  useEffect(() => {
    if (!active) {
      core.deactivate();
      return;
    }
    apiRef.current = core.api;
    return () => {
      if (apiRef.current === core.api) apiRef.current = null;
    };
  }, [active, apiRef, core]);

  // A new viewport or a late-known image size can leave the pan outside its bounds.
  useEffect(() => {
    core.reclamp();
    core.measure();
  }, [core, width, height, ratio]);

  // The browser must not pinch-zoom the page or scroll it vertically over the image. Sideways
  // panning stays with the browser so the pager swipes.
  const webTouch = Platform.OS === "web" ? ({ touchAction: "pan-x", userSelect: "none" } as ViewStyle) : null;

  return (
    <View
      ref={viewRef}
      collapsable={false}
      onLayout={() => core.measure()}
      style={[{ width, height, overflow: "hidden" }, webTouch]}
      {...core.handlers}
    >
      <Animated.View
        style={{
          width,
          height,
          transform: [{ translateX: tx }, { translateY: ty }, { scale }],
        }}
      >
        {children}
      </Animated.View>
    </View>
  );
}
