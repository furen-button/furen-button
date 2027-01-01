import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { captionFile, collectCaptions, listStreams, planCaptions } from './captions.mjs';

const HOUR = 3600_000;
const START = Date.parse('2027-01-01T00:00:00Z');
const videos = Array.from({ length: 25 }, (_, i) => ({ videoId: `v${i}`, title: `配信${i}` }));
const ids = (from, to) => videos.slice(from, to).map((v) => v.videoId);

/** fail(videoId) が返したエラーを投げ、'none' なら字幕なしにする。 */
function setup(t) {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'furen-captions-test-'));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  for (const method of ['log', 'warn']) {
    t.mock.method(console, method, () => {});
  }
  return async (hours, fail = () => null) => {
    const asked = [];
    const ok = await collectCaptions({
      videos, cache, pause: 0, clock: () => START + hours * HOUR,
      fetch: async (videoId) => {
        asked.push(videoId);
        const result = fail(videoId);
        if (result instanceof Error) {
          throw result;
        }
        if (result === 'none') {
          return false;
        }
        fs.writeFileSync(captionFile(videoId, cache), '{}');
        return true;
      },
    });
    return { asked, ok, cache };
  };
}

test('1 回 10 本で止め、次の回は取得済みを飛ばして続きから取る', async (t) => {
  const collect = setup(t);
  assert.deepEqual((await collect(0)).asked, ids(0, 10));
  assert.deepEqual((await collect(1)).asked, [], '続けて実行しても 10 本を超えない');
  assert.deepEqual((await collect(24)).asked, ids(10, 20));
  assert.deepEqual((await collect(48)).asked, ids(20, 25));
  assert.deepEqual((await collect(72)).asked, []);
});

test('YouTube に止められたらその場で終え、休んだ後に同じ動画から続ける', async (t) => {
  const collect = setup(t);
  const blocked = await collect(0, (id) => id === 'v3' && new Error("ERROR: Sign in to confirm you're not a bot"));
  assert.deepEqual(blocked.asked, ids(0, 4));
  assert.equal(blocked.ok, false);
  assert.deepEqual((await collect(12)).asked, [], '休む間は取りに行かない');
  assert.deepEqual((await collect(24)).asked, ids(3, 13));
});

test('取れない動画でつまずき続けず、後日また試す', async (t) => {
  const collect = setup(t);
  const broken = (id) => ['v0', 'v1'].includes(id) && new Error('Private video');
  assert.deepEqual((await collect(0, broken)).asked, ids(0, 2), '続けて 2 本失敗したら終える');
  assert.deepEqual((await collect(12, broken)).asked, ids(2, 12));
  assert.deepEqual((await collect(24, broken)).asked, ids(0, 2));
  assert.deepEqual((await collect(48, broken)).asked, ids(12, 22));
  assert.deepEqual((await collect(72)).asked, [...ids(0, 2), ...ids(22, 25)]);
});

test('字幕の無い動画は失敗に数えない', async (t) => {
  const collect = setup(t);
  const { asked, ok } = await collect(0, () => 'none');
  assert.deepEqual(asked, ids(0, 10));
  assert.equal(ok, true);
});

test('強制終了の後は、残った書きかけとロックを片付けて続ける', async (t) => {
  const collect = setup(t);
  const { cache } = await collect(0);
  const partial = path.join(cache, 'captions/.tmp-v10.ja-orig.json3');
  fs.writeFileSync(partial, '{"ev');
  fs.writeFileSync(path.join(cache, 'captions.lock'), '999999999');
  assert.deepEqual((await collect(24)).asked, ids(10, 20));
  assert.equal(fs.existsSync(partial), false);
  fs.writeFileSync(path.join(cache, 'captions.lock'), String(process.pid));
  assert.deepEqual((await collect(48)).asked, [], '動いている間は重ねて動かない');
});

test('前の記録の、字幕の無かった回数を引き継ぐ', (t) => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'furen-captions-test-'));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cache, 'state.json'), JSON.stringify({ used: [], noCaptions: { v0: 3 } }));
  assert.equal(planCaptions({ videos, cache, now: START }).ready.length, 25);
});

test('一覧から、終わった配信だけを新しい順に出す', () => {
  const item = (id, publishedAt, duration, liveBroadcastContent = 'none') => ({
    id, snippet: { title: id, publishedAt, liveBroadcastContent }, contentDetails: { duration },
  });
  assert.deepEqual(listStreams([
    item('old', '2026-01-01T00:00:00Z', 'PT10M'), item('short', '2026-01-02T00:00:00Z', 'PT59S'),
    item('new', '2026-01-03T00:00:00Z', 'P1DT1S'), item('soon', '2026-01-04T00:00:00Z', 'P0D', 'upcoming'),
    item('live', '2026-01-05T00:00:00Z', 'PT3H', 'live'),
  ]).map((v) => v.videoId), ['new', 'old']);
});
