import assert from "node:assert/strict";
import { test } from "node:test";
import { IDENTITY, MAX_SCALE, clampPan, clampScale, fitSize, isZoomed, zoomAt } from "../shared/zoom";

const viewport = { width: 400, height: 800 };

test("fitSize fits wide and tall images inside the viewport", () => {
  assert.deepEqual(fitSize(viewport, 2), { width: 400, height: 200 });
  assert.deepEqual(fitSize(viewport, 0.25), { width: 200, height: 800 });
  assert.deepEqual(fitSize(viewport, null), viewport);
});

test("clampScale keeps the scale between 1x and 5x", () => {
  assert.equal(clampScale(0.3), 1);
  assert.equal(clampScale(9), MAX_SCALE);
  assert.equal(clampScale(Number.NaN), 1);
});

test("zoomAt keeps the point under the fingers in place", () => {
  const focal = { x: 120, y: -200 };
  const start = { scale: 1.5, x: 30, y: -40 };
  const next = zoomAt(start, 3, focal);
  const before = { x: (focal.x - start.x) / start.scale, y: (focal.y - start.y) / start.scale };
  const after = { x: (focal.x - next.x) / next.scale, y: (focal.y - next.y) / next.scale };
  assert.ok(Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9);
  assert.equal(zoomAt(IDENTITY, 2.5, { x: 0, y: 0 }).x, 0);
});

test("clampPan allows panning only where the image overflows", () => {
  const fit = fitSize(viewport, 2); // 400 x 200
  // At 2x the image is 800 x 400: it overflows sideways by 200 each way and not vertically.
  assert.deepEqual(clampPan({ scale: 2, x: 999, y: 999 }, viewport, fit), { scale: 2, x: 200, y: 0 });
  assert.deepEqual(clampPan({ scale: 2, x: -999, y: -5 }, viewport, fit), { scale: 2, x: -200, y: 0 });
  assert.deepEqual(clampPan({ scale: 1, x: 50, y: 50 }, viewport, fit), IDENTITY);
});

test("isZoomed ignores a scale within rounding of fitted", () => {
  assert.equal(isZoomed({ scale: 1.01, x: 0, y: 0 }), false);
  assert.equal(isZoomed({ scale: 1.2, x: 0, y: 0 }), true);
});
