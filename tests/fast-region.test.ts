import test from "node:test";
import assert from "node:assert/strict";
import { captureRegion } from "../receive/fast-region";

test("full scan at start and every fourth submitted frame", () => {
  assert.equal(captureRegion(1280, 960, 0, 0).full, true);
  assert.equal(captureRegion(1280, 960, 4, 50).full, true);
});
test("center crop stays inside landscape and portrait frames", () => {
  for (const [w, h] of [[1280, 960], [960, 1280]]) {
    const r = captureRegion(w, h, 1, 50);
    assert.equal(r.full, false);
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= w && r.y + r.height <= h);
    assert.ok(r.width * r.height < w * h);
  }
});
test("recover with full scan after losing signal", () => {
  assert.equal(captureRegion(1280, 960, 2, 1001).full, true);
  assert.equal(captureRegion(1280, 960, 3, 1001).full, false);
});
