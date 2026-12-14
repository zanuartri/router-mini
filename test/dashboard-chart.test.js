import test from "node:test";
import assert from "node:assert/strict";
import { providerAttemptScale } from "../src/dashboard.js";

test("provider attempts use six-step ticks ending at zero and stack bar heights", () => {
  const buckets = [{ ok: 10, failed: 2 }, { ok: 0, failed: 0 }, { ok: 5, failed: 1 }];
  const { axis, axisMax, heights } = providerAttemptScale(buckets);
  assert.equal(axisMax, 18);
  assert.deepEqual(axis, [18, 12, 6, 0]);
  assert.deepEqual([...axis].reverse(), [0, 6, 12, 18]);
  assert.equal(axis.at(-1), 0);
  assert.deepEqual(heights[0], { ok: 10 / 18 * 100, failed: 2 / 18 * 100 });
  assert.equal(heights[1].ok, 0);
  assert.equal(heights[1].failed, 0);
  assert.equal(heights[2].ok + heights[2].failed, 100 / 3);
});

test("provider attempts keep integer, evenly spaced ticks above large peaks", () => {
  const { axis, axisMax } = providerAttemptScale([{ ok: 25, failed: 2 }]);
  assert.deepEqual(axis, [27, 18, 9, 0]);
  assert.deepEqual([...axis].reverse(), [0, 9, 18, 27]);
  assert.equal(axis.at(-1), 0);
  assert.equal(axisMax, 27);
});
