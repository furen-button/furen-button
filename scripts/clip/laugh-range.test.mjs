import assert from 'node:assert/strict';
import test from 'node:test';
import { laughLevel, laughShare, laughSpans, nearestLaugh } from './laugh-range.mjs';

// 0.1 秒おきの値。[値, 個数] で書く。
const series = (...runs) => runs.flatMap(([value, count]) => Array(count).fill(value));
const rounded = (spans) => spans.map((s) => [s.start, s.end].map((v) => Math.round(v * 100) / 100));

test('笑い声らしい所を、切れ目をつないで 1 つの区間にする', () => {
  assert.deepEqual(rounded(laughSpans(series([0, 20], [0.5, 10], [0, 5], [0.2, 5], [0, 20]))), [[1.95, 3.95]]);
  assert.deepEqual(rounded(laughSpans(series([0, 10], [0.5, 10], [0, 20], [0.5, 10]))), [[0.95, 1.95], [3.95, 4.95]]);
  assert.deepEqual(laughSpans(series([0, 10], [0.04, 10], [0, 10])), []);
  assert.deepEqual(laughSpans([]), []);
});

test('仮の位置に近い笑い声を選び、遠いものは選ばない', () => {
  const scores = series([0, 50], [0.5, 10], [0, 50], [0.5, 10], [0, 50]);
  assert.ok(Math.abs(nearestLaugh(scores, 5.5).start - 4.95) < 0.01);
  assert.ok(Math.abs(nearestLaugh(scores, 10).start - 10.95) < 0.01);
  assert.equal(nearestLaugh(scores, 0), null);
});

test('話し声が重なるほど、笑い声の割合が小さい', () => {
  const laugh = series([0, 10], [0.4, 10], [0, 10]);
  const span = { start: 1, end: 1.9 };
  assert.ok(Math.abs(laughShare({ laugh, speech: series([0.9, 10], [0.1, 10], [0.9, 10]) }, span) - 0.8) < 0.001);
  assert.ok(Math.abs(laughShare({ laugh, speech: series([0, 10], [0.6, 10], [0, 10]) }, span) - 0.4) < 0.001);
  assert.equal(laughShare({ laugh: [0, 0], speech: [0, 0] }, { start: 0, end: 0.1 }), 0);
});

test('範囲の中だけの音量を出す', () => {
  assert.ok(Math.abs(laughLevel({ power: series([1, 10], [0.001, 10], [1, 10]) }, { start: 1, end: 1.9 }) + 30) < 0.001);
  assert.equal(laughLevel({ power: [0, 0] }, { start: 0, end: 0.1 }), -Infinity);
});
