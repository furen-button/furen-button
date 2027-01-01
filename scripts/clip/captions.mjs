#!/usr/bin/env node
// まだ字幕を取っていない配信の自動字幕を、少しずつ集める。くり返し実行すると続きから進む。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { root } from '../create_button_element/build-dataset.mjs';
import { run } from './media.mjs';

export const CACHE = path.join(root, 'cache/clip-find');
export const CAPTIONS_PER_RUN = 10; // 続けて 20 本取ると YouTube に止められた
const VIDEO_LIST = path.join(root, 'dataset/videolists/furen.json');
const MIN_STREAM_SEC = 600; // これより短いのは、ショートや歌の動画
const HOUR = 3600_000;
// 何時間空ければよいかは公表されていないので、目安。
const WINDOW_MS = 6 * HOUR; // この間に取るのは、何回実行しても合わせて CAPTIONS_PER_RUN 本まで
const BLOCKED_MS = 20 * HOUR; // 止められたら、次の日の同じ時刻の回まで休む
const LOCK_MS = HOUR;
const USAGE = `使い方:
  npm run clip:captions              字幕の無い配信を新しい順に ${CAPTIONS_PER_RUN} 本まで取る
  npm run clip:captions -- --status  取らずに、進み具合だけを見る

  続けて実行しても、${WINDOW_MS / HOUR} 時間に合わせて ${CAPTIONS_PER_RUN} 本（clip:find -- --fetch の分も含む）を超えない。
  YouTube に止められたらその回は終え、${BLOCKED_MS / HOUR} 時間は取りに行かない。
  配信の一覧は dataset/videolists/furen.json。新しい配信は git pull で入る。`;

const BLOCKED = /not a bot|HTTP Error 429|Too Many Requests|rate.?limit|try again later/i;

export const captionFile = (videoId, cache = CACHE) => path.join(cache, 'captions', `${videoId}.json3`);

/** 字幕集めの記録。候補の記録（state.json）は下書き作成中に長く開かれるので、ファイルを分ける。
 * attempts … 取りに行った時刻、blockedUntil … 休む期限、tries … 取れなかった動画の回数と時刻 */
function loadLog(cache) {
  const file = path.join(cache, 'captions.json');
  if (fs.existsSync(file)) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  // 前は state.json の noCaptions に、字幕の無かった回数だけを残していた。
  const old = path.join(cache, 'state.json');
  const counts = fs.existsSync(old) ? JSON.parse(fs.readFileSync(old, 'utf8')).noCaptions ?? {} : {};
  return { attempts: [], blockedUntil: 0, tries: Object.fromEntries(Object.entries(counts).map(([id, count]) => [id, { count, at: 0 }])) };
}

function saveLog(cache, log) {
  const file = path.join(cache, 'captions.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(log, null, 1));
  fs.renameSync(`${file}.tmp`, file);
}

/** 取れなかった動画は 1、2、4 … 最大 32 日後に回す。同じ動画で毎回つまずいて、先へ進めなくなるのを防ぐ。 */
const waiting = (tried, now) => tried && now < tried.at + Math.min(2 ** (tried.count - 1), 32) * 24 * HOUR - 4 * HOUR;

/** 残りと、いま何本取ってよいかを出す。 */
export function planCaptions({ videos, cache = CACHE, now = Date.now(), log = loadLog(cache) }) {
  const missing = videos.filter((v) => !fs.existsSync(captionFile(v.videoId, cache)));
  const ready = missing.filter((v) => !waiting(log.tries[v.videoId], now));
  const recent = log.attempts.filter((at) => at > now - WINDOW_MS);
  const blocked = now < log.blockedUntil;
  const room = blocked ? 0 : Math.max(0, CAPTIONS_PER_RUN - recent.length);
  // 枠が空くのは、いちばん古い 1 本が WINDOW_MS より前になったとき。
  const resumeAt = blocked ? log.blockedUntil : room === 0 ? Math.min(...recent) + WINDOW_MS : now;
  return { missing, ready, blocked, room, resumeAt };
}

/** 同時に 2 つ動くと本数の上限を超えるので、1 つだけにする。強制終了で残ったものは外す。 */
function lock(cache) {
  const file = path.join(cache, 'captions.lock');
  const alive = () => {
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > LOCK_MS) {
        return false;
      }
      process.kill(Number(fs.readFileSync(file, 'utf8')) || process.pid, 0);
      return true;
    } catch (error) {
      return error.code === 'EPERM';
    }
  };
  if (fs.existsSync(file) && !alive()) {
    fs.rmSync(file, { force: true });
  }
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') {
      return null;
    }
    throw error;
  }
  return () => fs.rmSync(file, { force: true });
}

async function fetchCaption(videoId, cache) {
  const base = path.join(cache, 'captions', `.tmp-${videoId}`);
  await run('yt-dlp', ['--skip-download', '--write-auto-subs', '--sub-langs', 'ja-orig', '--sub-format', 'json3', '--quiet', '--no-warnings',
    '-o', base, '--', `https://www.youtube.com/watch?v=${videoId}`], { timeout: 120_000 });
  const file = `${base}.ja-orig.json3`;
  if (!fs.existsSync(file)) {
    return false;
  }
  JSON.parse(fs.readFileSync(file, 'utf8')); // 壊れたものを取得済みにしない
  fs.renameSync(file, captionFile(videoId, cache));
  return true;
}

/** videos の順に、字幕の無いものを上限まで取る。問題なく終われば true。 */
export async function collectCaptions({ videos, cache = CACHE, fetch = fetchCaption, clock = Date.now, pause = 2000 }) {
  const dir = path.join(cache, 'captions');
  fs.mkdirSync(dir, { recursive: true });
  const unlock = lock(cache);
  if (!unlock) {
    console.warn('⚠️ 別の字幕集めが動いているので、何もしません');
    return false;
  }
  try {
    // 途中で止まった回の書きかけ。
    for (const name of fs.readdirSync(dir).filter((n) => n.startsWith('.tmp-'))) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
    const log = loadLog(cache);
    const { ready, room } = planCaptions({ videos, cache, now: clock(), log });
    const targets = ready.slice(0, room);
    let ok = true;
    let failures = 0;
    for (const [i, { videoId, title }] of targets.entries()) {
      if (i > 0) {
        await sleep(pause);
      }
      const now = clock();
      // 途中で止められても数え漏れないよう、取りに行く前に残す。
      log.attempts = [...log.attempts.filter((at) => at > now - WINDOW_MS), now];
      saveLog(cache, log);
      let found = false;
      try {
        found = await fetch(videoId, cache);
        console.log(`${found ? '📝' : '－ 字幕なし'} ${title}`);
        failures = 0;
      } catch (error) {
        ok = false;
        console.warn(`⚠️ ${title}: ${error.message}`);
        if (BLOCKED.test(error.message)) {
          // 動画のせいではないので、この動画は次の回にまた先頭から取る。
          log.blockedUntil = clock() + BLOCKED_MS;
          saveLog(cache, log);
          console.warn('YouTube に止められたので、この回は終わります');
          break;
        }
        failures++;
      }
      if (found) {
        delete log.tries[videoId];
      } else {
        log.tries[videoId] = { count: (log.tries[videoId]?.count ?? 0) + 1, at: now };
      }
      saveLog(cache, log);
      if (failures >= 2) {
        console.warn('続けて失敗したので、この回は終わります');
        break;
      }
    }
    return ok;
  } finally {
    unlock();
  }
}

export function printStatus({ videos, cache = CACHE, now = Date.now() }) {
  const { missing, ready, blocked, room, resumeAt } = planCaptions({ videos, cache, now });
  const later = missing.length - ready.length;
  console.log(`字幕 ${videos.length - missing.length} / ${videos.length} 本（残り ${missing.length} 本${later ? `、うち ${later} 本は取れなかったので後日` : ''}）`);
  if (ready.length > 0 && room === 0) {
    console.log(`${blocked ? 'YouTube に止められたので' : `${WINDOW_MS / HOUR} 時間に ${CAPTIONS_PER_RUN} 本の上限なので`}、次に取れるのは ${new Date(resumeAt).toLocaleString('ja-JP')} から`);
  }
}

/** ISO 8601 の長さ（PT2H59M36S）を秒にする。 */
function seconds(duration) {
  const [, d, h, m, s] = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(duration ?? '') ?? [];
  return Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0);
}

/** チャンネルの動画一覧から、終わった配信を新しい順に出す。 */
export function listStreams(items) {
  return items.filter((v) => v.snippet.liveBroadcastContent === 'none' && seconds(v.contentDetails?.duration) >= MIN_STREAM_SEC)
    .sort((a, b) => b.snippet.publishedAt.localeCompare(a.snippet.publishedAt))
    .map((v) => ({ videoId: v.id, title: v.snippet.title }));
}

async function main() {
  const { values } = parseArgs({ options: { status: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const videos = listStreams(JSON.parse(fs.readFileSync(VIDEO_LIST, 'utf8')));
  if (!values.status) {
    console.log(`🕒 ${new Date().toLocaleString('ja-JP')}`);
    await run('yt-dlp', ['--version']); // 無いときに、動画の失敗として数えない
    if (!await collectCaptions({ videos })) {
      process.exitCode = 1;
    }
  }
  printStatus({ videos });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  });
}
