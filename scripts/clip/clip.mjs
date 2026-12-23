// クリップ指定の読み取り・検査と、YAML への書き込み。外部コマンドは使わない。
import fs from 'node:fs';
import path from 'node:path';

const MIN_SEC = 0.2;
export const MAX_SEC = 60;

/** YouTube の URL か動画 ID から { videoId, start } を取る。start は URL の t（無ければ null）。 */
export function parseVideo(value) {
  const text = String(value ?? '').trim();
  if (/^[\w-]{11}$/.test(text)) {
    return { videoId: text, start: null };
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`YouTube の URL か動画 ID ではありません: ${text}`);
  }
  const host = url.hostname.replace(/^(www|m)\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  let id = null;
  if (host === 'youtu.be') {
    id = parts[0];
  } else if (host === 'youtube.com') {
    id = ['live', 'shorts', 'embed'].includes(parts[0]) ? parts[1] : url.searchParams.get('v');
  }
  if (!/^[\w-]{11}$/.test(id ?? '')) {
    throw new Error(`YouTube の動画 URL ではありません: ${text}`);
  }
  const t = url.searchParams.get('t') ?? url.searchParams.get('start');
  return { videoId: id, start: t === null ? null : parseTime(t) };
}

/** 「1:23:45.678」「83.5」「1h2m3s」を秒にする。ミリ秒に丸める。 */
export function parseTime(value) {
  const text = String(value ?? '').trim();
  let sec = NaN;
  const units = text.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/);
  if (/^(\d+:){0,2}\d+(\.\d+)?$/.test(text)) {
    const parts = text.split(':').map(Number);
    if (parts.slice(1).every((n) => n < 60)) {
      sec = parts.reduce((sum, n) => sum * 60 + n, 0);
    }
  } else if (text && units) {
    sec = Number(units[1] ?? 0) * 3600 + Number(units[2] ?? 0) * 60 + Number(units[3] ?? 0);
  }
  if (!Number.isFinite(sec)) {
    throw new Error(`時刻が読めません: ${text || '（空）'}（例: 1:23:45.678、83.5）`);
  }
  return Math.round(sec * 1000) / 1000;
}

/** 秒を既存の YAML と同じ「0:01:17.399」の形にする。 */
export function formatTime(sec) {
  const ms = Math.round(sec * 1000);
  const pad = (n, width) => String(n).padStart(width, '0');
  return `${Math.floor(ms / 3600000)}:${pad(Math.floor(ms / 60000) % 60, 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`;
}

const toList = (value) => (Array.isArray(value) ? value : String(value ?? '').split(','))
  .map((c) => String(c).trim()).filter(Boolean);

/** 入力 1 件を検査して揃える。categories は使ってよいカテゴリ名の Set。 */
export function normalizeClip(input, { categories, allowNewCategory = false }) {
  const { videoId, start: urlStart } = parseVideo(input.url);
  const hasStart = input.start !== undefined && input.start !== '';
  if (!hasStart && urlStart === null) {
    throw new Error('start（開始時刻）がありません');
  }
  const start = hasStart ? parseTime(input.start) : urlStart;
  const hasEnd = input.end !== undefined && input.end !== '';
  const hasDuration = input.duration !== undefined && input.duration !== '';
  if (hasEnd === hasDuration) {
    throw new Error('end（終了時刻）と duration（長さ）のどちらか一方を書いてください');
  }
  const end = hasEnd ? parseTime(input.end) : Math.round((start + parseTime(input.duration)) * 1000) / 1000;
  const duration = Math.round((end - start) * 1000) / 1000;
  if (duration < MIN_SEC || duration > MAX_SEC) {
    throw new Error(`長さが ${duration} 秒です。${MIN_SEC}〜${MAX_SEC} 秒にしてください（終了時刻と長さの取り違えに注意）`);
  }
  const name = String(input.name ?? '').trim();
  if (!name || /[\r\n]/.test(name)) {
    throw new Error('name（セリフ）を 1 行で書いてください');
  }
  const category = [...new Set(toList(input.category))];
  if (category.length === 0) {
    throw new Error('category（カテゴリ）がありません');
  }
  const unknown = category.filter((c) => !categories.has(c));
  if (unknown.length > 0 && !allowNewCategory) {
    throw new Error(`知らないカテゴリです: ${unknown.join(', ')}（使えるもの: ${[...categories].join(', ')}。新しく作るなら --new-category）`);
  }
  if (category.some((c) => !/^[\w-]+$/.test(c))) {
    throw new Error('カテゴリ名は英数字・_・- にしてください');
  }
  const tag = String(input.tag ?? '').trim();
  if (tag && !/^[\w-]+$/.test(tag)) {
    throw new Error('tag は英数字・_・- にしてください');
  }
  return { videoId, start, end, duration, name, ruby: String(input.ruby ?? '').trim(), category, tag };
}

/** 保存名。再生数のキーになるので、作った後は変えない。Firebase のキーに使えない「.」は入れない。 */
export const clipBaseName = ({ videoId, start }) => `${videoId}-${String(Math.round(start * 1000)).padStart(8, '0')}`;

/** dataset/sounds/<tag>.yml に足す 1 件。書き方は既存のファイルに合わせる。 */
export function clipYaml(clip) {
  const q = JSON.stringify;
  return `- name: ${q(clip.name)}
  ruby: ${q(clip.ruby)}
  source: ${q(clip.tag)}
  fileName: ${q(clip.fileName)}
  category: [${clip.category.map(q).join(', ')}]
  clipUrl: ${q(`https://www.youtube.com/watch?v=${clip.videoId}&t=${Math.floor(clip.start)}`)}
  videoId: ${q(clip.videoId)}
  startTime: ${q(formatTime(clip.start))}
  durationTime: ${q(formatTime(clip.duration))}
`;
}

const videoUrl = (videoId) => `https://www.youtube.com/watch?v=${videoId}`;

/** sources.yml の文字列で、動画の空の tag を埋める。ほかの行は変えない。 */
export function setSourceTag(text, videoId, tag) {
  const lines = text.split('\n');
  const urlAt = lines.indexOf(`  url: ${videoUrl(videoId)}`);
  let tagAt = urlAt;
  while (tagAt >= 0 && !lines[tagAt].startsWith('- ')) {
    tagAt--;
  }
  if (tagAt < 0 || lines[tagAt] !== "- tag: ''") {
    throw new Error(`dataset/sources.yml の ${videoId} に tag を書けません`);
  }
  lines[tagAt] = `- tag: '${tag}'`;
  return lines.join('\n');
}

/** sources.yml に無い動画（ほかのチャンネルのコラボなど）を末尾に足す文字列。 */
export const sourceYaml = ({ tag, title, publishedAt, videoId }) => `- tag: '${tag}'
  title: ${JSON.stringify(title)}
  publishedAt: '${publishedAt}'
  url: ${videoUrl(videoId)}
  note: ''
`;

/** 動画の tag を決める。既に付いていればそれを使い、無ければ指定か動画 ID にする。 */
export function resolveTag({ videoId, tag }, sources) {
  const source = sources.find((s) => s.url === videoUrl(videoId));
  if (source?.tag) {
    if (tag && tag !== source.tag) {
      throw new Error(`この動画の tag は「${source.tag}」です（指定: ${tag}）`);
    }
    return { tag: source.tag, source };
  }
  const chosen = tag || videoId;
  if (sources.some((s) => s.tag === chosen)) {
    throw new Error(`tag「${chosen}」は別の動画で使っています`);
  }
  return { tag: chosen, source };
}

/** 末尾に改行が無いファイルにも安全に足す。 */
export function appendText(file, text) {
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${text}`);
}
