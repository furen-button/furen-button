import assert from 'node:assert/strict';
import test from 'node:test';
import { findCandidates, parseCaptions } from './candidates.mjs';
import { audioScore, laughLift, laughMarks, laughScore, ranksOf, sortByLaugh } from './laugh.mjs';

const V = 'aaaaaaaaaaa';
const caption = (...events) => parseCaptions({ events: events.map(([sec, utf8]) => ({ tStartMs: sec * 1000, segs: [{ utf8 }] })) });

test('[笑い] の数と、次の発言までの長さを見る', () => {
  const look = (c, from, to) => { const { marks, alone } = laughMarks(c, from, to); return [marks, alone]; };
  const c = caption([10, '[笑い]'], [11, 'それでね'], [20, '[笑い]'], [22, '[笑い]'], [26, 'はい'], [90, '[笑い]']);
  assert.deepEqual(look(c, 5, 15), [1, 1]);
  assert.deepEqual(look(c, 15, 30), [2, 5]);
  assert.deepEqual(look(c, 80, 95), [1, 5]);
  assert.deepEqual(look(c, 40, 50), [0, 0]);
  assert.deepEqual(look(caption([10, '[笑い]'], [11, '[叫び声]'], [12, '[笑い]'], [14, 'はい']), 5, 15), [2, 4]);
  // 印が窓の前から続いていても、窓の中の印を数える。
  assert.deepEqual(look(caption([10, '[笑い]'], [20, '[笑い]'], [23, 'はい']), 15, 25), [1, 3]);
});

test('直前まで話していた笑いは、主役でないとみなす', () => {
  const clear = (...events) => laughMarks(caption(...events), 5, 15).clear;
  assert.equal(clear([6, 'ずっと前の長い長い発言です'], [10, '[笑い]']), 1);
  assert.equal(clear([9, 'うわー。'], [9.5, '[叫び声]'], [10, '[笑い]']), 0.75);
  assert.equal(clear([9, 'ねえ、まだ引いてないってば聞いてよ'], [10, '[笑い]']), 0);
});

test('笑い反応は、ふだんとの差で見る', () => {
  const usual = Array.from({ length: 100 }, (_, i) => ({ t: i * 5, users: 5 }));
  assert.equal(laughLift(usual, 250), 0);
  assert.equal(laughLift(usual.map((r) => (r.t === 260 ? { ...r, users: 20 } : r)), 250), 4);
  assert.equal(laughLift([{ t: 260, users: 2 }], 250), 0);
  assert.equal(laughLift([], 250), 0);
});

test('音声の判定値があれば重く見て、無ければ字幕とチャットだけで決める', () => {
  const c = { start: 100, end: 105, category: 'waraigoe', users: 0 };
  const input = { caption: caption([101, '[笑い]'], [102, 'はい']) };
  const plain = laughScore(c, input);
  assert.equal(plain.audio, null);
  assert.ok(laughScore(c, { ...input, audio: [{ start: 101, end: 104, score: 0.9 }] }).score > plain.score);
  assert.ok(laughScore(c, { ...input, audio: [{ start: 101, end: 104, score: 0 }] }).score < plain.score);
  assert.equal(laughScore(c, { ...input, audio: [{ start: 900, end: 904, score: 1 }] }).score, plain.score);
  assert.equal(audioScore([{ start: 0, end: 2, score: 0.2 }, { start: 1, end: 3, score: 0.6 }], 0, 5), 0.6);
});

test('笑い声が続く場面を、反応の多いだけの場面より上にする', () => {
  const candidates = findCandidates({
    rules: [{ category: 'waraigoe', speech: '\\[笑い\\]', minReaction: 5 }], notTalk: '歌枠',
    videos: [{ videoId: V, title: '雑談', date: '2026-12-01', duration: 2000 }], chat: [],
    reactions: [{ videoId: V, t: 505, users: 30 }, { videoId: V, t: 1005, users: 10 }],
    laughs: [{ videoId: V, t: 1005, users: 10 }],
    captions: new Map([[V, caption([500, '[笑い]'], [500.5, 'それで'], [1000, '[笑い]'], [1003, '[笑い]'], [1010, 'はい'])]]), clips: [],
  });
  assert.deepEqual(candidates.map((c) => c.at), [500, 1000]);
  const sorted = sortByLaugh(candidates);
  assert.deepEqual(sorted.map((c) => c.at), [1000, 500]);
  assert.deepEqual(ranksOf(sorted, [{ videoId: V, start: 1001, end: 1004 }, { videoId: V, start: 1500, end: 1502 }]), [1, null]);
});
