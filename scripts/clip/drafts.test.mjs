import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { listDrafts, normalizeDraft, rangeFromLines, readDraft, saveDraft, toTranscript } from './drafts.mjs';
import { createReviewServer } from './review.mjs';

const ID = 'QGjjGRoMqvE';
const DRAFT = `${ID}-00100000`;

function makeRepo(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'furen-draft-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const dir of ['dataset/sounds', 'public/dataset', 'public/sounds', `drafts/${DRAFT}`]) {
    fs.mkdirSync(path.join(base, dir), { recursive: true });
  }
  fs.writeFileSync(path.join(base, 'dataset/sources.yml'), `---\nsources:\n- tag: ''\n  title: T\n  publishedAt: '2025-07-09'\n  url: https://www.youtube.com/watch?v=${ID}\n  note: ''\n`);
  fs.writeFileSync(path.join(base, 'public/dataset/categories.json'), JSON.stringify({ se: { description: 'd' }, game: { description: 'd' } }));
  fs.writeFileSync(path.join(base, 'drafts', DRAFT, 'draft.json'), JSON.stringify({
    ...normalizeDraft({ url: ID, start: '100', name: 'ピー' }, ['se']), window: { start: 90, end: 110 },
  }));
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x240:r=30:d=20', '-f', 'lavfi', '-i', 'sine=d=20', '-shortest', '-preset', 'ultrafast',
    path.join(base, 'drafts', DRAFT, 'source.mp4')]);
  return base;
}

test('下書きは開始時刻だけでも作れる', () => {
  const draft = normalizeDraft({ url: `https://youtu.be/${ID}?t=100` }, []);
  assert.deepEqual([draft.id, draft.start, draft.end], [DRAFT, 100, 103]);
  assert.throws(() => normalizeDraft({ url: ID }, []), /start/);
  assert.throws(() => normalizeDraft({ url: ID, start: '1', category: 'x' }, ['se']), /知らない/);
  assert.throws(() => normalizeDraft({ url: ID, start: '10', end: '5' }, []), /長さ/);
});

test('文字起こしの時刻を動画の秒にする', () => {
  const segments = [{ start: 0, end: 4, text: ' ちら ', words: [{ start: 1.2, end: 1.5 }, { start: 1.5, end: 2 }] }, { start: 4, end: 5, text: ' ' }];
  assert.deepEqual(toTranscript({ segments }, 90), [{ start: 91.2, end: 92, text: 'ちら' }]);
});

test('文字起こしの行に範囲を合わせ、両端の静かな所を除く', (t) => {
  const base = makeRepo(t);
  // 5〜7 秒だけ音が鳴る。window は 90 秒から始まる。
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', "sine=d=20,volume='if(between(t,5,7),1,0)':eval=frame", path.join(base, 'drafts', DRAFT, 'source.mp4')]);
  const draft = { ...readDraft(DRAFT, base), transcript: [{ start: 91, end: 92, text: 'あ' }, { start: 93, end: 96, text: 'い' }, { start: 96, end: 98, text: 'う' }] };
  const range = rangeFromLines(draft, 2, 3, base);
  assert.equal(range.name, 'い う');
  assert.ok(Math.abs(range.start - 94.95) < 0.05 && Math.abs(range.end - 97.15) < 0.05, JSON.stringify(range));
  assert.equal(rangeFromLines({ ...draft, transcript: [...draft.transcript, { start: 97.05, end: 98, text: 'え' }] }, 2, 3, base).end, 97.05);
  assert.throws(() => rangeFromLines(draft, 3, 4, base), /1〜3/);
  assert.throws(() => rangeFromLines(draft, NaN, NaN, base), /1〜3/);
  assert.equal(saveDraft(DRAFT, { ...draft, ...range, note: '理由' }, base).note, '理由');
  assert.equal(saveDraft(DRAFT, { ...draft, ...range, note: undefined }, base).note, '理由');
});

test('画面から保存して採用する', async (t) => {
  const base = makeRepo(t);
  const server = createReviewServer(base);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = async (action, body, headers = { origin }) => {
    const res = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const edit = { id: DRAFT, start: 101.5, end: 103, name: 'ピー', ruby: '', category: ['se'], tag: 'pii' };

  assert.equal((await post('save', edit, { origin: 'http://example.com' })).status, 403);
  assert.equal((await post('delete', { id: '../../dataset' })).status, 400);
  assert.match((await post('adopt', { id: DRAFT })).data.error, /category/);
  assert.match((await post('save', { ...edit, end: 200 })).data.error, /範囲/);
  assert.equal(listDrafts(base).length, 1);
  assert.equal(fs.readdirSync(path.join(base, 'dataset/sounds')).length, 0);

  assert.equal((await post('save', edit)).status, 200);
  const { status, data } = await post('adopt', { id: DRAFT });
  assert.equal(status, 200, data.error);
  assert.equal(data.fileName, `pii/${ID}-00101500.mp3`);
  const [sound] = JSON.parse(fs.readFileSync(path.join(base, 'public/dataset/sounds.json'), 'utf8'));
  assert.equal(sound.ruby, 'ぴー');
  assert.ok(sound.normalizedFileName && sound.movieFileName);
  const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(base, 'public/sounds', data.fileName)]));
  assert.ok(Math.abs(seconds - 1.5) < 0.06, String(seconds));
  assert.deepEqual(fs.readdirSync(path.join(base, 'drafts')), []);
});
