import assert from 'node:assert/strict';
import test from 'node:test';
import { laughSpans, nearestLaugh } from './laugh-range.mjs';

// 0.1 秒おきの値。[値, 個数] で書く。
const series = (...runs) => runs.flatMap(([value, count]) => Array(count).fill(value));
const rounded = (spans) => spans.map((s) => [s.start, s.end].map((v) => Math.round(v * 100) / 100));

test('笑い声らしい所を、切れ目をつないで 1 つの区間にする', () => {
  assert.deepEqual(rounded(laughSpans(series([0, 20], [0.5, 10], [0, 5], [0.2, 5], [0, 20]))), [[1.95, 3.95]]);
  assert.deepEqual(rounded(laughSpans(series([0, 10], [0.5, 10], [0, 20], [0.5, 10]))), [[0.95, 1.95], [3.95, 4.95]]);
  assert.deepEqual(laughSpans(series([0, 10], [0.04, 10], [0, 10])), []);
  assert.equal(laughSpans(series([0, 10], [0.06, 10], [0, 5], [0.3, 5], [0, 20]))[0].peak, 0.3);
  assert.deepEqual(laughSpans([]), []);
});

test('仮の位置に近い笑い声を選び、遠いものは選ばない', () => {
  const scores = series([0, 50], [0.5, 10], [0, 50], [0.5, 10], [0, 50]);
  assert.ok(Math.abs(nearestLaugh(scores, 5.5).start - 4.95) < 0.01);
  assert.ok(Math.abs(nearestLaugh(scores, 10).start - 10.95) < 0.01);
  assert.equal(nearestLaugh(scores, 0), null);
});
