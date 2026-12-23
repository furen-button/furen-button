// 区間の取得と、mp3・mp4 の書き出し。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const TARGET_LUFS = -23;
const PEAK_LIMIT_DBTP = -2;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const ATTEMPTS = 2;

// 高さ 240 で足りる。縦長の動画は幅の条件で拾う。
const FORMAT = [
  'bestvideo[height<=240][ext=mp4]+bestaudio[ext=m4a]',
  'bestvideo[width<=240][ext=mp4]+bestaudio[ext=m4a]',
  'best[ext=mp4]',
  'best',
].join('/');

// 応答が止まったときに ffmpeg が待ち続けないようにする。
const FFMPEG_INPUT = 'ffmpeg_i:-reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5 -rw_timeout 20000000';

export async function run(command, args, options = {}) {
  try {
    return await execFileAsync(command, args, { maxBuffer: 32 * 1024 * 1024, ...options });
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`${command} が見つかりません`);
    }
    if (error.killed) {
      throw new Error(`${command} が時間内に終わりませんでした`);
    }
    const tail = String(error.stderr ?? '').trim().split('\n').slice(-3).join('\n');
    throw new Error(`${command} が失敗しました: ${tail || error.message}`);
  }
}

export const ffmpeg = (args) => run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args]);

export async function streamDurations(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', file]);
  const of = (type) => Number(JSON.parse(stdout).streams.find((s) => s.codec_type === type)?.duration ?? 0);
  return { video: of('video'), audio: of('audio') };
}

/** 動画の [start, end] 秒だけを outDir に取る。途中で切れたファイルは捨てて 1 回だけ取り直す。
 * minDuration はこれだけあれば足りる長さ（範囲が動画の終わりを越えるとき用）。 */
export async function downloadSection({ videoId, start, end, outDir, minDuration = end - start }) {
  const file = path.join(outDir, 'source.mp4');
  let failure;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    try {
      await run('yt-dlp', [
        '--no-playlist', '--quiet', '--no-warnings', '-f', FORMAT, '--merge-output-format', 'mp4',
        '--download-sections', `*${start}-${end}`, '--force-keyframes-at-cuts',
        '--downloader-args', FFMPEG_INPUT,
        '-o', file, '--', `https://www.youtube.com/watch?v=${videoId}`,
      ], { timeout: DOWNLOAD_TIMEOUT_MS, killSignal: 'SIGINT' });
      const { video, audio } = await streamDurations(file);
      if (Math.min(video, audio) >= minDuration - 0.25) {
        return file;
      }
      failure = new Error(`取得した動画が短すぎます（期待 ${minDuration} 秒、映像 ${video} 秒、音声 ${audio} 秒）`);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/** 動画の題名と公開日時を取る。 */
export async function fetchVideoInfo(videoId) {
  const { stdout } = await run('yt-dlp', [
    '--no-playlist', '--skip-download', '--no-warnings', '--print', '%(.{title,timestamp,upload_date})j',
    '--', `https://www.youtube.com/watch?v=${videoId}`,
  ], { timeout: DOWNLOAD_TIMEOUT_MS });
  const { title, timestamp, upload_date: day } = JSON.parse(stdout);
  const publishedAt = timestamp
    ? new Date(timestamp * 1000).toISOString().replace('.000Z', 'Z')
    : day?.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
  if (!title || !publishedAt) {
    throw new Error(`動画の題名か公開日が取れません: ${videoId}`);
  }
  return { title, publishedAt };
}

/** ebur128 の結果から、-23 LUFS に揃えるゲイン（dB）を出す。上げるときは音割れしない所で止める。測れなければ null。 */
export function gainFromSummary(stderr) {
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  const level = (label) => Number(summary.match(new RegExp(`\\s${label}:\\s+(-?[\\d.]+)`))?.[1] ?? NaN);
  const loudness = level('I');
  const peak = level('Peak');
  // 無音や 0.4 秒未満は -70 になる。
  if (!Number.isFinite(loudness) || loudness <= -70) {
    return null;
  }
  const wanted = TARGET_LUFS - loudness;
  const gain = wanted > 0 && Number.isFinite(peak) ? Math.min(wanted, Math.max(0, PEAK_LIMIT_DBTP - peak)) : wanted;
  return Math.round(gain * 100) / 100;
}

/** <base>.mp3（元の音量）、<base>-normalized.mp3、<base>-scaled.mp4 を outDir に作る。offset は source の何秒目から使うか。 */
export async function encodeClip({ source, offset = 0, duration, outDir, base }) {
  const input = ['-ss', String(offset), '-i', source, '-t', String(duration)];
  const { stderr } = await ffmpeg(['-nostats', ...input, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-']);
  const gain = gainFromSummary(stderr);
  const volume = `volume=${gain ?? 0}dB`;
  const files = [`${base}.mp3`, `${base}-normalized.mp3`, `${base}-scaled.mp4`];
  const [mp3, normalized, movie] = files.map((f) => path.join(outDir, f));
  const mp3Options = ['-map', '0:a:0', '-ar', '44100', '-ac', '2', '-b:a', '128k'];
  await ffmpeg([...input, ...mp3Options, mp3]);
  await ffmpeg([...input, ...mp3Options, '-af', volume, normalized]);
  await ffmpeg([...input, '-map', '0:v:0', '-map', '0:a:0', '-vf', 'scale=-2:240', '-c:v', 'libx264', '-crf', '23',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '44100', '-b:a', '128k', '-af', volume, '-movflags', '+faststart', movie]);
  return { files, gain };
}
