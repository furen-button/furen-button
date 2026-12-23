import assert from 'node:assert/strict';
import test from 'node:test';
import { FAILSAFE_SCHEMA, load } from 'js-yaml';
import { buildCategories, buildSounds } from '../create_button_element/build-dataset.mjs';
import { clipBaseName, clipYaml, formatTime, normalizeClip, parseTime, parseVideo, resolveTag, setSourceTag, sourceYaml } from './clip.mjs';
import { gainFromSummary } from './media.mjs';
import { toRuby } from './ruby.mjs';

const ID = 'QGjjGRoMqvE';
const yaml = (text) => load(text, { schema: FAILSAFE_SCHEMA });
const options = { categories: new Set(['se', 'game']) };
const input = { url: ID, start: '0:26:08', end: '0:26:13', name: 'コナコナ', category: 'se' };

test('URL と動画 ID を読む', () => {
  assert.deepEqual(parseVideo(ID), { videoId: ID, start: null });
  assert.deepEqual(parseVideo(`https://www.youtube.com/watch?v=${ID}&t=1568s`), { videoId: ID, start: 1568 });
  assert.deepEqual(parseVideo(`https://youtu.be/${ID}?t=5`), { videoId: ID, start: 5 });
  assert.equal(parseVideo(`https://www.youtube.com/live/${ID}?si=x`).videoId, ID);
  assert.throws(() => parseVideo(`https://example.com/watch?v=${ID}`));
  assert.throws(() => parseVideo('--exec=x'));
});

test('時刻を読み書きする', () => {
  assert.equal(parseTime('1:23:45.678'), 5025.678);
  assert.equal(parseTime('83.5'), 83.5);
  assert.equal(parseTime('1h2m3s'), 3723);
  for (const bad of ['', '1:75', 'abc', '-3']) {
    assert.throws(() => parseTime(bad));
  }
  assert.equal(formatTime(77.399), '0:01:17.399');
  assert.equal(formatTime(5025.678), '1:23:45.678');
});

test('入力を検査する', () => {
  assert.equal(normalizeClip(input, options).duration, 5);
  assert.equal(normalizeClip({ ...input, end: undefined, duration: '1.2' }, options).end, 1569.2);
  // 終了時刻を長さの欄に書いた誤り（omise-cchi で実際にあった）。
  assert.throws(() => normalizeClip({ ...input, end: undefined, duration: '0:26:13' }, options), /取り違え/);
  assert.throws(() => normalizeClip({ ...input, duration: '5' }, options), /どちらか一方/);
  assert.throws(() => normalizeClip({ ...input, category: 'nazo' }, options), /知らないカテゴリ/);
  assert.throws(() => normalizeClip({ ...input, tag: '../x' }, options), /tag/);
  assert.throws(() => normalizeClip({ ...input, name: '' }, options), /name/);
});

test('書いた YAML を読み戻せる', () => {
  const clip = { ...normalizeClip({ ...input, name: '"引用" と \\ と: #' }, options), tag: '20250709', ruby: 'よみ', fileName: 'a/b.mp3' };
  const [read] = yaml(clipYaml(clip));
  assert.equal(read.name, clip.name);
  assert.equal(read.source, '20250709');
  assert.equal(read.durationTime, '0:00:05.000');
  assert.equal(read.clipUrl, `https://www.youtube.com/watch?v=${ID}&t=1568`);
  assert.equal(clipBaseName(clip), `${ID}-01568000`);
});

test('sources.yml は対象の tag だけを変える', () => {
  const text = `---\nsources:\n${sourceYaml({ tag: '', title: 'A: "x"', publishedAt: '2025-07-09T15:26:39Z', videoId: 'aaaaaaaaaaa' })}${sourceYaml({ tag: '', title: 'B', publishedAt: '2025-07-10', videoId: ID })}`;
  const { sources } = yaml(setSourceTag(text, ID, '-abc'));
  assert.deepEqual(sources.map((s) => s.tag), ['', '-abc']);
  assert.equal(sources[0].title, 'A: "x"');
  assert.throws(() => setSourceTag(setSourceTag(text, ID, 'x'), ID, 'y'));
});

test('tag を決める', () => {
  const sources = [{ tag: 'omise', url: `https://www.youtube.com/watch?v=${ID}` }, { tag: '', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' }];
  assert.equal(resolveTag({ videoId: ID, tag: '' }, sources).tag, 'omise');
  assert.throws(() => resolveTag({ videoId: ID, tag: 'other' }, sources));
  assert.equal(resolveTag({ videoId: 'aaaaaaaaaaa', tag: '' }, sources).tag, 'aaaaaaaaaaa');
  assert.throws(() => resolveTag({ videoId: 'aaaaaaaaaaa', tag: 'omise' }, sources));
});

test('音量のゲイン', () => {
  const summary = (i, peak) => `Summary:\n\n  Integrated loudness:\n    I:         ${i} LUFS\n\n  True peak:\n    Peak:       ${peak} dBFS\n`;
  assert.equal(gainFromSummary(summary('-15.0', '-1.0')), -8);
  assert.equal(gainFromSummary(summary('-30.0', '-20.0')), 7);
  assert.equal(gainFromSummary(summary('-30.0', '-5.0')), 3);
  assert.equal(gainFromSummary(summary('-70.0', '-inf')), null);
});

test('読みを作る', async () => {
  assert.equal(await toRuby('見てるよ〜！'), 'みてるよ');
});

test('一覧は読みの順に並べ、無いファイルは空にする', () => {
  const sound = (ruby, file) => ({ name: ruby, ruby, source: 't', fileName: `t/${file}.mp3`, category: ['se'], clipUrl: '' });
  const sources = [{ tag: 't', title: 'T', publishedAt: '2025-07-09T15:26:39Z', url: 'u' }];
  const list = buildSounds([sound('い', 'b'), sound('あ', 'a')], sources, (f) => f === 't/a-normalized.mp3');
  assert.deepEqual(list.map((s) => s.normalizedFileName), ['t/a-normalized.mp3', '']);
  assert.equal(list[0].sourceDate, '2025-07-09');
  assert.throws(() => buildSounds([sound('あ', 'a')], [], () => false), /tag/);
  assert.deepEqual(Object.keys(buildCategories([sound('あ', 'a')], { z: { description: 'd' } })), ['se', 'z']);
});
