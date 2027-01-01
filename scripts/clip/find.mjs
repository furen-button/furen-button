#!/usr/bin/env node
// 配信のチャットと自動字幕から、クリップにできそうな場面を探し、選んだものを下書きにする。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { loadSounds, root } from '../create_button_element/build-dataset.mjs';
import { findCandidates, matchTranscript, parseCaptions, pickTop } from './candidates.mjs';
import { parseTime, parseVideo } from './clip.mjs';
import { draftDir, listDrafts, makeDrafts, normalizeDraft, readDraft, saveDraft } from './drafts.mjs';
import { LAUGH, NOT_TALK, REACTION, RULES } from './find-rules.mjs';
import { ranksOf, sortByLaugh } from './laugh.mjs';
import { run } from './media.mjs';
import { loadCategories } from './store.mjs';

const CHANNEL = 'UCuep1JCrMvSxOGgGhBfJuYw';
// 梢桃音さんの分と混ざらないよう、保存先はこのリポジトリの中に分ける。
const ARCHIVER = process.env.YT_COMMENT_ARCHIVER || path.join(root, '../yt-comment-archiver');
const CACHE = path.join(root, 'cache/clip-find');
const ARCHIVE = path.join(CACHE, 'archive');
const CAPTIONS = path.join(CACHE, 'captions');
// 音声から笑い声を判定した結果。{ <videoId>: [{ start, end, score }] }、score は 0〜1。無くてもよい。
const LAUGH_AUDIO = path.join(CACHE, 'laugh-audio.json');
const STATE = path.join(CACHE, 'state.json');
const CAPTIONS_PER_RUN = 10; // 続けて 20 本取ると YouTube に止められた
const USAGE = `使い方:
  npm run clip:find -- --fetch 10                      チャットを新しい配信から 10 本、字幕を ${CAPTIONS_PER_RUN} 本まで集める
  npm run clip:find -- [--category lucky] [--limit 20] 候補を見る
  npm run clip:find -- --draft 5 [--category lucky]    上位 5 件を下書きにする
  npm run clip:find -- --pick <id,id>                  選んだ候補を下書きにする
  npm run clip:find -- --drop <id,id>                  候補から外す

  --category  ${RULES.map((r) => r.category).join('、')}、highlight（盛り上がり。カテゴリは後で決める）
  --sort      laugh（笑い声らしい順。--category waraigoe の既定）か reaction（反応の多い順。ほかの既定）
  --check     公開済みのわらいごえと、選んだのに採用しなかった場面の順位を、2 つの並べ方で比べる
  --json      候補を JSON で出す

  一度選んだ場面と外した場面は、次から候補に出ない。`;

const loadState = () => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { used: [], noCaptions: {} });

function saveState(state) {
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(`${STATE}.tmp`, JSON.stringify(state, null, 1));
  fs.renameSync(`${STATE}.tmp`, STATE);
}

const captionFile = (videoId) => path.join(CAPTIONS, `${videoId}.json3`);

function queryArchive() {
  if (!fs.existsSync(path.join(ARCHIVE, 'live_chat'))) {
    throw new Error('まだチャットを集めていません。先に npm run clip:find -- --fetch 10 を実行してください');
  }
  const result = spawnSync('uv', ['run', '--quiet', '--project', ARCHIVER, 'python', path.join(root, 'scripts/clip/find-query.py')], {
    input: JSON.stringify({ data: ARCHIVE, pattern: RULES.flatMap((r) => r.chat ?? []).join('|'), reaction: REACTION, laugh: LAUGH }),
    encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`集めたチャットを読めません\n${result.error?.message ?? result.stderr}`);
  }
  return JSON.parse(result.stdout);
}

/** 公開済みのクリップの範囲。長さの無い古いものは、URL の時刻の前後 15 秒とみなす。 */
function soundRange(sound) {
  if (sound.videoId && sound.startTime && sound.durationTime) {
    const start = parseTime(sound.startTime);
    return [{ videoId: sound.videoId, start, end: start + parseTime(sound.durationTime) }];
  }
  // youtube.com/clip/ の URL と空の URL からは場面が分からない。
  if (!sound.clipUrl || sound.clipUrl.includes('/clip/')) {
    return [];
  }
  const { videoId, start } = parseVideo(sound.clipUrl);
  return start === null ? [] : [{ videoId, start: start - 15, end: start + 15 }];
}

const knownClips = (state) => [...loadSounds().flatMap(soundRange), ...listDrafts(), ...state.used];

function search(clips) {
  const archive = queryArchive();
  const captions = new Map(archive.videos.filter((v) => fs.existsSync(captionFile(v.videoId)))
    .map((v) => [v.videoId, parseCaptions(JSON.parse(fs.readFileSync(captionFile(v.videoId), 'utf8')))]));
  const audio = fs.existsSync(LAUGH_AUDIO) ? JSON.parse(fs.readFileSync(LAUGH_AUDIO, 'utf8')) : {};
  return { ...archive, captions, candidates: findCandidates({ ...archive, rules: RULES, notTalk: NOT_TALK, captions, audio, clips }) };
}

async function fetchCaption(videoId) {
  fs.mkdirSync(CAPTIONS, { recursive: true });
  const base = path.join(CAPTIONS, `.tmp-${videoId}`);
  await run('yt-dlp', ['--skip-download', '--write-auto-subs', '--sub-langs', 'ja-orig', '--sub-format', 'json3', '--quiet', '--no-warnings',
    '-o', base, '--', `https://www.youtube.com/watch?v=${videoId}`], { timeout: 120_000 });
  const file = `${base}.ja-orig.json3`;
  if (!fs.existsSync(file)) {
    return false;
  }
  fs.renameSync(file, captionFile(videoId));
  return true;
}

async function fetchAll(count, state) {
  if (!Number.isInteger(count) || count < 0) {
    throw new Error('--fetch は 0 以上の整数にしてください');
  }
  if (count > 0) {
    // コメントは使わない。取ると、最近の配信の取り直しだけで件数の枠を使ってしまう。
    const { status } = spawnSync('uv', ['run', 'yt-archive', 'run', '--channel', CHANNEL, '--skip-comments', '--limit', String(count)], {
      cwd: ARCHIVER, stdio: 'inherit', env: { ...process.env, YT_ARCHIVE_DATA_DIR: ARCHIVE },
    });
    if (status !== 0) {
      console.warn('⚠️ チャットを全部は集められませんでした。集まった分で続けます');
      process.exitCode = 1;
    }
  }
  const targets = queryArchive().videos.filter((v) => !fs.existsSync(captionFile(v.videoId)) && (state.noCaptions[v.videoId] ?? 0) < 3);
  let failures = 0;
  for (const { videoId, title } of targets.slice(0, CAPTIONS_PER_RUN)) {
    try {
      const found = await fetchCaption(videoId);
      console.log(`${found ? '📝' : '－ 字幕なし'} ${title}`);
      if (!found) {
        state.noCaptions[videoId] = (state.noCaptions[videoId] ?? 0) + 1;
      }
      failures = 0;
    } catch (error) {
      console.warn(`⚠️ ${title}: ${error.message}`);
      process.exitCode = 1;
      if (++failures >= 2) {
        console.warn('続けて失敗したので、字幕はここまでにします。時間を置いて --fetch 0 で続きを取れます');
        break;
      }
    }
    await sleep(2000);
  }
  saveState(state);
  console.log(`残りの字幕 ${targets.filter((v) => !fs.existsSync(captionFile(v.videoId))).length} 本`);
}

function print(candidates) {
  for (const c of candidates) {
    console.log(`${c.id}  反応 ${c.reaction} 人${c.by !== 'highlight' && c.users ? `・目印 ${c.users} 人` : ''}${c.category === 'waraigoe' ? `・笑い声らしさ ${Math.round(c.laugh.score * 100)}` : ''}`);
    console.log(`  ${c.date} ${c.title}`);
    console.log(`  https://www.youtube.com/watch?v=${c.videoId}&t=${Math.max(0, Math.floor(c.start) - 5)}`);
    if (c.speech) {
      console.log(`  発言: ${c.speech}`);
    }
    if (c.chat.length > 0) {
      console.log(`  チャット: ${c.chat.join(' / ').slice(0, 120)}`);
    }
  }
}

/** 公開済みのわらいごえと、選んだのに採用しなかった場面が、並べ方ごとに何番目に来るかを出す。 */
function check(state) {
  const { candidates, videos, captions } = search([]);
  const collected = new Set(videos.map((v) => v.videoId));
  const overlaps = (a, b) => a.videoId === b.videoId && a.start < b.end + 2 && a.end > b.start - 2;
  const clips = loadSounds().filter((s) => String(s.category).split(',').includes('waraigoe')).flatMap(soundRange).filter((c) => collected.has(c.videoId));
  // 下書きに残っている場面は、まだ決まっていない。
  const undecided = [...clips, ...listDrafts()];
  const rejected = state.used.filter((u) => u.id.startsWith('waraigoe/') && collected.has(u.videoId) && !undecided.some((c) => overlaps(c, u)));
  const byReaction = candidates.filter((c) => c.category === 'waraigoe');
  const byLaugh = sortByLaugh(byReaction);
  const summary = (list) => {
    const found = list.filter((r) => r !== null).sort((a, b) => a - b);
    return `上位 10 件に ${found.filter((r) => r <= 10).length}、上位 1/4 に ${found.filter((r) => r <= byReaction.length / 4).length}、中央 ${found[found.length >> 1] ?? '－'} 位`;
  };
  console.log(`わらいごえの候補は全 ${byReaction.length} 件`);
  for (const [name, list] of [['公開済み', clips], ['採用しなかった', rejected]]) {
    const laugh = ranksOf(byLaugh, list);
    const reaction = ranksOf(byReaction, list);
    console.log(`\n${name} ${list.length} 件（候補に出たのは ${laugh.filter((r) => r !== null).length} 件）\n笑い声  反応  場面`);
    list.forEach((c, i) => {
      const parts = byLaugh[laugh[i] - 1]?.laugh;
      const detail = parts ? `  印 ${parts.marks}・続く ${parts.alone.toFixed(1)} 秒・前の静かさ ${parts.clear.toFixed(2)}・反応 ${parts.laughs.toFixed(1)} 倍・目印 ${parts.named} 人` : '';
      console.log(`${String(laugh[i] ?? '－').padStart(5)} ${String(reaction[i] ?? '－').padStart(5)}   https://www.youtube.com/watch?v=${c.videoId}&t=${Math.floor(c.start)}${captions.has(c.videoId) ? '' : '（字幕なし）'}${detail}`);
    });
    console.log(`  笑い声らしい順: ${summary(laugh)}\n  反応の多い順:   ${summary(reaction)}`);
  }
}

async function draft(picked, state) {
  const known = loadCategories();
  const drafts = new Map(picked.map((c) => [c, normalizeDraft({
    url: c.videoId, start: c.start.toFixed(3), end: c.end.toFixed(3), category: c.category,
    note: `候補 ${c.id}・反応 ${c.reaction} 人${c.chat.length > 0 ? `・チャット「${c.chat.slice(0, 3).join(' / ')}」` : ''}${c.speech ? `・字幕「${c.speech}」` : ''}`,
  }, known)]));
  const { made } = await makeDrafts([...drafts.values()].filter((d) => !fs.existsSync(draftDir(d.id))));
  for (const [c, d] of drafts) {
    if (made.includes(d.id)) {
      const speech = RULES.find((r) => r.category === c.category)?.speech;
      const saved = readDraft(d.id);
      const matched = speech && matchTranscript(saved, speech);
      if (matched) {
        saveDraft(d.id, { ...saved, ...matched });
      }
      state.used.push({ id: c.id, videoId: c.videoId, start: c.start, end: c.end });
    }
  }
  saveState(state);
  console.log(`✅ 下書き ${made.length} 件を作りました。npm run clip:review で確かめてください`);
  if (made.length < picked.length) {
    process.exitCode = 1;
  }
}

async function main() {
  const text = { type: 'string' };
  const { values } = parseArgs({
    options: { fetch: text, category: text, limit: { type: 'string', default: '20' }, draft: text, pick: text, drop: text, sort: text, check: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const state = loadState();
  if (values.fetch !== undefined) {
    await fetchAll(Number(values.fetch), state);
    return;
  }
  if (values.check) {
    check(state);
    return;
  }
  const sort = values.sort ?? (values.category === 'waraigoe' ? 'laugh' : 'reaction');
  if (!['laugh', 'reaction'].includes(sort)) {
    throw new Error('--sort は laugh か reaction にしてください');
  }
  const names = [...RULES.map((r) => r.category), 'highlight'];
  if (values.category && !names.includes(values.category)) {
    throw new Error(`探せるカテゴリは ${names.join('、')} です`);
  }
  const { candidates, videos, captions } = search(knownClips(state));
  const choose = (ids) => ids.split(',').map((id) => id.trim()).filter(Boolean).map((id) => {
    const found = candidates.find((c) => c.id === id);
    if (!found) {
      throw new Error(`候補にありません: ${id}`);
    }
    return found;
  });
  if (values.drop) {
    const dropped = choose(values.drop);
    state.used.push(...dropped.map(({ id, videoId, start, end }) => ({ id, videoId, start, end })));
    saveState(state);
    console.log(`候補から ${dropped.length} 件を外しました`);
    return;
  }
  if (values.pick) {
    await draft(choose(values.pick), state);
    return;
  }
  const inCategory = candidates.filter((c) => !values.category || (c.category || 'highlight') === values.category);
  const matched = sort === 'laugh' ? sortByLaugh(inCategory) : inCategory;
  const count = Number(values.draft ?? values.limit);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('件数は 1 以上の整数にしてください');
  }
  if (values.draft) {
    await draft(pickTop(matched, count), state);
    return;
  }
  if (values.json) {
    console.log(JSON.stringify(matched.slice(0, count), null, 1));
    return;
  }
  print(matched.slice(0, count));
  const counts = names.map((n) => `${n} ${candidates.filter((c) => (c.category || 'highlight') === n).length}`);
  console.log(`\n🔎 配信 ${videos.length} 本（字幕 ${captions.size} 本）から ${candidates.length} 件: ${counts.join(' / ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  });
}
