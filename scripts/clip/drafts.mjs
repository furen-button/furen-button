// 下書き（drafts/<id>/）の作成・読み書き・採用。時刻はすべて動画の先頭からの秒。
//   draft.json … 範囲・セリフなど
//   source.mp4 … 範囲の前後を広めに取った動画（window の区間）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildDataset, loadSounds, loadSources, root } from '../create_button_element/build-dataset.mjs';
import { MAX_SEC, clipBaseName, parseTime, parseVideo } from './clip.mjs';
import { downloadSection, encodeClip, ffmpeg, run, streamDurations } from './media.mjs';
import { loadCategories, planClips, registerClip } from './store.mjs';

const PAD_SEC = 10; // 範囲の前後に余分に取る秒数
const DEFAULT_SEC = 3; // 終了時刻が無いときの仮の長さ
export const EXTEND_SEC = 10;
const JOBS = 3; // 同時に取る本数。増やすと YouTube に止められやすい

const round = (sec) => Math.round(sec * 1000) / 1000;
const draftsDir = (base) => path.join(base, 'drafts');
const tmpDir = (id, base) => path.join(draftsDir(base), `.tmp-${id}`);

export function draftDir(id, base = root) {
  if (!/^[\w-]{11}-\d{8,}$/.test(id)) {
    throw new Error(`下書きの ID が不正です: ${id}`);
  }
  return path.join(draftsDir(base), id);
}

/** 入力 1 件を下書きの形にする。clip:add と違い、終了時刻・セリフ・カテゴリは後で決めてよい。 */
export function normalizeDraft(input, categories) {
  const { videoId, start: urlStart } = parseVideo(input.url);
  const start = input.start === undefined || input.start === '' ? urlStart : parseTime(input.start);
  if (start === null) {
    throw new Error('start（開始時刻）がありません');
  }
  let end = start + DEFAULT_SEC;
  if (input.end) {
    end = parseTime(input.end);
  } else if (input.duration) {
    end = start + parseTime(input.duration);
  }
  end = round(end);
  if (end <= start || end - start > MAX_SEC) {
    throw new Error(`長さが ${round(end - start)} 秒です。${MAX_SEC} 秒以内にしてください`);
  }
  const category = (Array.isArray(input.category) ? input.category : String(input.category ?? '').split(','))
    .map((c) => c.trim()).filter(Boolean);
  const unknown = category.filter((c) => !categories.includes(c));
  if (unknown.length > 0) {
    throw new Error(`知らないカテゴリです: ${unknown.join(', ')}`);
  }
  return {
    id: clipBaseName({ videoId, start }), videoId, start, end,
    name: String(input.name ?? '').trim(), ruby: String(input.ruby ?? '').trim(), category,
    tag: String(input.tag ?? '').trim(), note: String(input.note ?? '').trim(), transcript: [],
  };
}

export const readDraft = (id, base = root) => JSON.parse(fs.readFileSync(path.join(draftDir(id, base), 'draft.json'), 'utf8'));

function writeDraft(draft, base) {
  const file = path.join(draftDir(draft.id, base), 'draft.json');
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(draft, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
  return draft;
}

/** 動画を取り直して window を決める。取れるまで今のファイルには触らない。 */
async function fetchWindow(draft, start, end, base) {
  const outDir = tmpDir(draft.id, base);
  try {
    const file = await downloadSection({ videoId: draft.videoId, start, end, outDir, minDuration: draft.end - start });
    const { video, audio } = await streamDurations(file);
    fs.mkdirSync(draftDir(draft.id, base), { recursive: true });
    fs.renameSync(file, path.join(draftDir(draft.id, base), 'source.mp4'));
    // 取っている間に画面で直した分を戻さないよう、読み直してから書く。
    const current = draft.window ? readDraft(draft.id, base) : draft;
    return writeDraft({ ...current, window: { start, end: round(Math.min(end, start + Math.min(video, audio))) } }, base);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

export const createDraft = (draft, base = root) =>
  fetchWindow(draft, round(Math.max(0, draft.start - PAD_SEC)), round(draft.end + PAD_SEC), base);

/** 前か後ろに 10 秒広げる。 */
export async function extendDraft(id, side, base = root) {
  const draft = readDraft(id, base);
  const { start, end } = draft.window;
  const next = side === 'before' ? [round(Math.max(0, start - EXTEND_SEC)), end] : [start, round(end + EXTEND_SEC)];
  return fetchWindow(draft, ...next, base);
}

/** Whisper の結果を、動画の先頭からの秒の区間にする。 */
export const toTranscript = (result, windowStart) => result.segments
  .map(({ start, end, text, words }) => ({
    start: round(windowStart + (words?.[0]?.start ?? start)), end: round(windowStart + (words?.at(-1)?.end ?? end)), text: text.trim(),
  }))
  .filter((s) => s.text && s.end > s.start);

/** まとめて文字起こしする。モデルの読み込みに時間がかかるので 1 回の呼び出しに全部渡す。 */
export async function transcribeDrafts(ids, base = root) {
  const work = tmpDir('whisper', base);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  try {
    const wavs = [];
    for (const id of ids) {
      const wav = path.join(work, `${id}.wav`);
      await ffmpeg(['-i', path.join(draftDir(id, base), 'source.mp4'), '-vn', '-ac', '1', '-ar', '16000', wav]);
      wavs.push(wav);
    }
    // 動画 ID が - で始まってもオプションと間違われないよう、絶対パスで渡す。
    await run('whisper', ['--model', process.env.WHISPER_MODEL || 'turbo', '--language', 'ja', '--word_timestamps', 'True',
      '--condition_on_previous_text', 'False', '--verbose', 'False', '--output_format', 'json', '--output_dir', work, ...wavs]);
    for (const id of ids) {
      const draft = readDraft(id, base);
      const transcript = toTranscript(JSON.parse(fs.readFileSync(path.join(work, `${id}.json`), 'utf8')), draft.window.start);
      writeDraft({ ...draft, transcript }, base);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** 下書きをまとめて作り、文字起こしをする。取れなかったものは飛ばす。 */
export async function makeDrafts(drafts, { transcribe = true, base = root } = {}) {
  const queue = [...drafts];
  const made = [];
  const failed = [];
  await Promise.all(Array.from({ length: JOBS }, async () => {
    for (let draft = queue.shift(); draft; draft = queue.shift()) {
      try {
        await createDraft(draft, base);
        made.push(draft.id);
        console.log(`🎞️ ${draft.id} ${draft.name}`);
      } catch (error) {
        failed.push(draft.id);
        console.error(`❌ ${draft.id}: ${error.message}`);
      }
    }
  }));
  if (made.length > 0 && transcribe) {
    console.log('🎤 文字起こしをしています');
    await transcribeDrafts(made, base).catch((error) => console.warn(`⚠️ 文字起こしはできませんでした（下書きは使えます）: ${error.message}`));
  }
  return { made, failed };
}

/** 同じ動画で時間が重なる、公開済みのクリップの名前。 */
function overlaps(draft, sounds) {
  return sounds.filter((s) => {
    if (s.videoId !== draft.videoId || !s.startTime || !s.durationTime) {
      return false;
    }
    const start = parseTime(s.startTime);
    return start < draft.end && start + parseTime(s.durationTime) > draft.start;
  }).map((s) => s.name);
}

export function listDrafts(base = root) {
  if (!fs.existsSync(draftsDir(base))) {
    return [];
  }
  const sources = new Map(loadSources(base).map((s) => [s.url, s]));
  const sounds = loadSounds(base);
  return fs.readdirSync(draftsDir(base)).sort()
    .filter((id) => !id.startsWith('.') && fs.existsSync(path.join(draftsDir(base), id, 'draft.json')))
    .map((id) => {
      const draft = readDraft(id, base);
      const source = sources.get(`https://www.youtube.com/watch?v=${draft.videoId}`);
      return { ...draft, title: source?.title ?? '', fixedTag: source?.tag ?? '', overlaps: overlaps(draft, sounds) };
    });
}

/** 直した項目を保存する。 */
export function saveDraft(id, changes, base = root) {
  const draft = readDraft(id, base);
  const start = round(Number(changes.start));
  const end = round(Number(changes.end));
  if (!(start >= draft.window.start && end <= draft.window.end && start < end)) {
    throw new Error('範囲が取得済みの動画の外です');
  }
  const known = loadCategories(base);
  const text = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  return writeDraft({
    ...draft, start, end, name: text(changes.name), ruby: text(changes.ruby), tag: text(changes.tag),
    category: known.filter((c) => changes.category?.includes(c)), note: changes.note === undefined ? draft.note : text(changes.note),
  }, base);
}

const RATE = 8000;
const FRAME = RATE / 100;

/** 範囲の両端の静かな所を除く。Whisper の時刻は、前の無音を含んで早く始まることがある。確認画面と同じ基準。 */
export function trimQuiet({ id, window }, start, end, base = root) {
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(draftDir(id, base), 'source.mp4'), '-ss', String(start - window.start), '-t', String(end - start),
    '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const peaks = [];
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const frame = Math.floor(i / 2 / FRAME);
    peaks[frame] = Math.max(peaks[frame] ?? 0, Math.abs(pcm.readInt16LE(i)));
  }
  const limit = Math.max(0, ...peaks) * 0.2;
  if (limit === 0) {
    return [start, end];
  }
  return [round(start + peaks.findIndex((v) => v >= limit) / 100), round(start + (peaks.findLastIndex((v) => v >= limit) + 1) / 100)];
}

/** 文字起こしの first〜last 行目（1 から）に、範囲とセリフを合わせる。 */
export function rangeFromLines(draft, first, last, base = root) {
  const lines = draft.transcript.slice(first - 1, last);
  if (!(first >= 1 && first <= last && last <= draft.transcript.length)) {
    throw new Error(`文字起こしは 1〜${draft.transcript.length} 行目です`);
  }
  const [start, end] = trimQuiet(draft, Math.max(draft.window.start, lines[0].start), Math.min(draft.window.end, lines.at(-1).end), base);
  // 少し余裕を持たせるが、隣の発言には掛けない。
  const from = Math.min(start, Math.max(start - 0.05, draft.window.start, draft.transcript[first - 2]?.end ?? 0));
  const to = Math.max(end, Math.min(end + 0.15, draft.window.end, draft.transcript[last]?.start ?? Infinity));
  return { start: from, end: to, name: lines.map((s) => s.text).join(' ') };
}

export const deleteDraft = (id, base = root) => fs.rmSync(draftDir(id, base), { recursive: true });

/** 下書きを公開用のデータに登録し、下書きを消す。 */
export async function adoptDraft(id, base = root) {
  const draft = readDraft(id, base);
  const { videoId: url, name, ruby, category, tag } = draft;
  const [clip] = await planClips([{ url, start: draft.start.toFixed(3), end: draft.end.toFixed(3), name, ruby, category, tag }], { base });
  const outDir = tmpDir(id, base);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  try {
    const encoded = await encodeClip({
      source: path.join(draftDir(id, base), 'source.mp4'), offset: round(clip.start - draft.window.start), duration: clip.duration, outDir, base: clip.base,
    });
    await registerClip(clip, { outDir, files: encoded.files }, base);
    buildDataset(base);
    deleteDraft(id, base);
    return { fileName: clip.fileName, gain: encoded.gain };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}
