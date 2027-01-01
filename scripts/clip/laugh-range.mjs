// 下書きの音声から、笑い声の範囲を推定する。値は目安なので、必ず人が聞いて直す。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { root } from '../create_button_element/build-dataset.mjs';
import { MAX_SEC } from './clip.mjs';
import { draftDir, readDraft, trimQuiet } from './drafts.mjs';
import { ffmpeg } from './media.mjs';

const STEP_SEC = 0.1; // laugh-range.py が値を出す間隔
// 既存のわらいごえのクリップで、ずれが小さくなるように選んだ値。
const PEAK = 0.05; // 範囲のどこかでこれ以上なら笑い声とみなす
const LEAD = 0.15; // 範囲の中で笑い声がこれより弱ければ、話し声などが主役とみなす
const EDGE = 0.03; // これを下回る所までを範囲にする
const JOIN_SEC = 1; // 息継ぎなどの切れ目は、ここまでつなげる
const NEAR_SEC = 3; // 仮の位置からこれより離れた笑い声は、別の場面とみなす
const QUIET_DB = -27; // 公開済みのわらいごえの 9 割以上は、これより大きい
const MARGIN_SEC = 0.2;

/** 笑い声らしさの並びから、笑い声の区間を選ぶ。秒は並びの先頭から。 */
export function laughSpans(scores) {
  const spans = [];
  let peak = 0;
  for (const [i, score] of [...scores, 0].entries()) {
    if (score >= EDGE) {
      peak = Math.max(peak, score);
      continue;
    }
    if (peak >= PEAK) {
      const first = scores.findLastIndex((s, k) => k < i && s < EDGE) + 1;
      const start = (first - 0.5) * STEP_SEC;
      const end = (i - 0.5) * STEP_SEC;
      if (spans.length > 0 && start - spans.at(-1).end <= JOIN_SEC) {
        spans.at(-1).end = end;
      } else {
        spans.push({ start, end });
      }
    }
    peak = 0;
  }
  return spans;
}

/** at 秒にいちばん近い笑い声。離れたものしか無ければ null。 */
export function nearestLaugh(scores, at) {
  const distance = (s) => Math.max(s.start - at, at - s.end, 0);
  const [nearest] = laughSpans(scores).filter((s) => distance(s) <= NEAR_SEC).sort((a, b) => distance(a) - distance(b));
  return nearest ?? null;
}

/** span の間の、笑い声の強さの割合（0〜1）。話し声が重なるほど小さい。 */
export function laughShare({ laugh, speech }, { start, end }) {
  const sum = (list) => list.slice(Math.max(0, Math.round(start / STEP_SEC)), Math.round(end / STEP_SEC) + 1).reduce((a, b) => a + b, 0);
  const laughing = sum(laugh);
  return laughing === 0 ? 0 : laughing / (laughing + sum(speech));
}

/** span の間の平均の音量（dB）。無音なら -Infinity。 */
export function laughLevel({ power }, { start, end }) {
  const list = power.slice(Math.max(0, Math.round(start / STEP_SEC)), Math.round(end / STEP_SEC) + 1);
  return 10 * Math.log10(list.reduce((a, b) => a + b, 0) / list.length);
}

/** 推定した範囲を動画の先頭からの秒で返す。share は笑い声の割合、leads は笑い声が主役か、level は音量、quiet は音量が小さいか。見つからなければ null。at も動画の先頭からの秒。 */
export function laughRange(draft, scores, at, base = root) {
  const { window } = draft;
  const found = nearestLaugh(scores.laugh, at - window.start);
  if (!found) {
    return null;
  }
  const share = laughShare(scores, found);
  const [start, end] = trimQuiet(draft, Math.max(window.start, window.start + found.start - MARGIN_SEC),
    Math.min(window.end, window.start + found.end + MARGIN_SEC), base);
  if (end <= start || end - start > MAX_SEC) {
    return null;
  }
  const level = laughLevel(scores, { start: start - window.start, end: end - window.start });
  return { start, end, share, leads: share >= LEAD, level, quiet: level < QUIET_DB };
}

/** 下書きごとの笑い声らしさ、話し声らしさ、音の強さ。モデルの読み込みを 1 回で済ませるため、まとめて渡す。 */
export async function laughScores(ids, base = root) {
  const work = path.join(base, 'drafts', '.tmp-laugh');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  try {
    const files = [];
    for (const id of ids) {
      const wav = path.join(work, `${id}.wav`);
      await ffmpeg(['-i', path.join(draftDir(id, base), 'source.mp4'), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
      files.push(wav);
    }
    const result = spawnSync('uv', ['run', '--quiet', '--no-project', '--python', '>=3.11', '--with', 'ai-edge-litert==2.5.1', '--with', 'numpy',
      'python', path.join(root, 'scripts/clip/laugh-range.py')], {
      input: JSON.stringify({ model: path.join(root, 'cache/models/yamnet.tflite'), files }), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status !== 0) {
      throw new Error(result.error?.message ?? result.stderr.trim().split('\n').slice(-3).join('\n'));
    }
    const list = JSON.parse(result.stdout);
    return new Map(ids.map((id, i) => [id, list[i]]));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** targets（{ id, at }）の笑い声の範囲。見つからなかったものは入らない。 */
export async function findLaughs(targets, base = root) {
  const scores = await laughScores(targets.map((t) => t.id), base);
  return new Map(targets.flatMap(({ id, at }) => {
    const range = laughRange(readDraft(id, base), scores.get(id), at, base);
    return range ? [[id, range]] : [];
  }));
}
