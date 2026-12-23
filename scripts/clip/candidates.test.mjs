import assert from 'node:assert/strict';
import test from 'node:test';
import { findBursts, findCandidates, findHighlights, findSpeech, matchTranscript, parseCaptions, pickTop, speechBetween } from './candidates.mjs';
import { NOT_TALK, REACTION, RULES } from './find-rules.mjs';
import { loadCategories } from './store.mjs';

const V = 'aaaaaaaaaaa';
const caption = (...events) => parseCaptions({ events: events.map(([sec, ...texts]) => ({ tStartMs: sec * 1000, segs: texts.map((utf8, i) => ({ utf8, tOffsetMs: i * 500 })) })) });
const people = (n, t, text) => Array.from({ length: n }, (_, i) => ({ videoId: V, t: t + i, user: `u${i}`, text }));

test('字幕の語を、区切りをまたいで探す', () => {
  const c = caption([10, 'ま、', 'いっ'], [11, '[音楽]'], [11.5, 'か\n'], [100, '[笑い]', 'はい']);
  assert.equal(c.text, 'ま、いっか[笑い]はい');
  assert.equal(c.times.length, c.text.length);
  assert.deepEqual(findSpeech(c, 'いっか').map((s) => s.at), [10.5]);
  assert.deepEqual(findSpeech(c, '\\[笑い\\]').map((s) => s.at), [100]);
  assert.equal(speechBetween(c, 99, 101), '[笑い]はい');
  assert.equal(speechBetween(c, 200, 300), '');
  assert.deepEqual(findSpeech(caption([10, 'ラッ'], [60, 'キー']), 'ラッキー'), []);
});

test('同じ人の連投は 1 人と数える', () => {
  assert.equal(findBursts(people(3, 100, 'x').map((m) => ({ ...m, user: 'same' })), 2).length, 0);
  const bursts = findBursts([...people(3, 100, 'x'), ...people(5, 400, 'x')], 3);
  assert.deepEqual(bursts.map((b) => [b.at, b.users]), [[400, 5], [100, 3]]);
});

test('ふだんより反応の多い所だけを盛り上がりにする', () => {
  const base = Array.from({ length: 400 }, (_, i) => ({ t: i * 5, users: 4 }));
  base[200].users = 20;
  base[2].users = 50; // 始まりのあいさつ
  assert.deepEqual(findHighlights(base, 2000).map((h) => h.at), [1000]);
});

test('公開済みの場面を除き、発言とチャットを 1 件にまとめる', () => {
  const input = {
    rules: [{ category: 'lucky', speech: 'ラッキー', chat: 'ラッキー', minUsers: 3 }], notTalk: '歌枠',
    videos: [{ videoId: V, title: '雑談', date: '2026-12-01', duration: 2000 }],
    chat: [...people(4, 505, 'ラッキー'), ...people(4, 1000, 'ラッキー')], reactions: [{ videoId: V, t: 505, users: 7 }],
    captions: new Map([[V, caption([500, 'ラッキー'])]]), clips: [],
  };
  const found = findCandidates(input);
  assert.deepEqual(found.map((c) => [c.by, c.id, c.users]), [['speech', `lucky/${V}/500`, 4], ['chat', `lucky/${V}/1000`, 4]]);
  assert.equal(found[0].reaction, 7);
  assert.equal(findCandidates({ ...input, clips: [{ videoId: V, start: 501, end: 502 }] }).length, 1);
});

test('上位は 1 配信に偏らせず、同じ場面を重ねない', () => {
  const c = (videoId, start) => ({ videoId, start, end: start + 5 });
  assert.deepEqual(pickTop([c('a', 0), c('a', 3), c('a', 50), c('a', 90), c('b', 0)], 3), [c('a', 0), c('a', 50), c('b', 0)]);
});

test('文字起こしから範囲とセリフを決める', () => {
  const draft = { start: 100, window: { start: 90, end: 110 }, transcript: [{ start: 90, end: 91, text: 'はい' }, { start: 104, end: 105, text: 'ラッキー' }] };
  assert.deepEqual(matchTranscript(draft, 'ラッキー'), { start: 103.9, end: 105.2, name: 'ラッキー' });
  assert.equal(matchTranscript(draft, 'まいっか'), null);
});

test('探し方の語は正しく、カテゴリは実在する', () => {
  const known = loadCategories();
  for (const pattern of [REACTION, NOT_TALK, ...RULES.flatMap((r) => [r.speech, r.chat]).filter(Boolean)]) {
    assert.doesNotThrow(() => new RegExp(pattern, 'u'));
  }
  assert.deepEqual(RULES.filter((r) => !known.includes(r.category) || (r.chat && !r.minUsers)), []);
});
