#!/usr/bin/env node
// クリップを追加する。区間の取得、mp3・mp4 の作成、YAML と JSON の更新まで行う。使い方は scripts/clip/README.md。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { FAILSAFE_SCHEMA, load } from 'js-yaml';
import { buildDataset, loadSounds, loadSources, root } from '../create_button_element/build-dataset.mjs';
import { appendText, clipBaseName, clipYaml, normalizeClip, resolveTag, setSourceTag, sourceYaml } from './clip.mjs';
import { downloadSection, encodeClip, fetchVideoInfo } from './media.mjs';
import { toRuby } from './ruby.mjs';

const JOBS = 3; // 同時に取る本数。増やすと YouTube に止められやすい
const USAGE = `使い方:
  npm run clip:add -- --url <URL> --start <時刻> --end <時刻> --name <セリフ> --category <カテゴリ,...>
  npm run clip:add -- --file <一覧.yml>

  --url           YouTube の URL か動画 ID。URL に t= があれば --start を省ける
  --end           終了時刻。代わりに --duration で長さを書いてもよい
  --ruby          読み。省くと自動で作る
  --tag           動画のフォルダ名。省くと動画 ID（既に tag のある動画はそれを使う）
  --new-category  新しいカテゴリを認める
  --dry-run       検査だけして、何も書かない`;

const sourcesFile = path.join(root, 'dataset/sources.yml');
const soundsDir = path.join(root, 'public/sounds');

function readInputs(values) {
  if (!values.file) {
    return [values];
  }
  const list = load(fs.readFileSync(values.file, 'utf8'), { schema: FAILSAFE_SCHEMA });
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`${values.file} にクリップの一覧がありません`);
  }
  return list;
}

/** 全件を検査して、作るものを決める。1 件でも誤りがあれば、まとめて示して止める。 */
async function plan(inputs, { allowNewCategory }) {
  const sources = loadSources();
  const categories = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'public/dataset/categories.json'), 'utf8'))));
  const used = new Set(loadSounds().map((s) => s.fileName));
  const clips = [];
  const errors = [];
  for (const [i, input] of inputs.entries()) {
    try {
      const clip = normalizeClip(input ?? {}, { categories, allowNewCategory });
      const { tag, source } = resolveTag(clip, sources);
      const base = clipBaseName(clip);
      const fileName = `${tag}/${base}.mp3`;
      if (used.has(fileName)) {
        throw new Error(`同じ動画・同じ開始時刻のクリップがあります: ${fileName}`);
      }
      const ruby = clip.ruby || await toRuby(clip.name);
      if (!ruby) {
        throw new Error('読みを作れません。ruby を書いてください');
      }
      used.add(fileName);
      if (source) {
        source.tag = tag; // 同じ動画の次のクリップでも同じ tag にする
      } else {
        sources.push({ tag, url: `https://www.youtube.com/watch?v=${clip.videoId}` });
      }
      clips.push({ ...clip, tag, base, fileName, ruby });
    } catch (error) {
      errors.push(`${i + 1} 件目${input?.name ? `「${input.name}」` : ''}: ${error.message}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`入力に誤りがあります。何も書いていません。\n  ${errors.join('\n  ')}`);
  }
  return clips;
}

/** 動画に tag を付ける。sources.yml に無い動画は、題名と日付を取って足す。 */
async function ensureSource({ videoId, tag }) {
  const source = loadSources().find((s) => s.url === `https://www.youtube.com/watch?v=${videoId}`);
  if (source?.tag) {
    return;
  }
  if (source) {
    fs.writeFileSync(sourcesFile, setSourceTag(fs.readFileSync(sourcesFile, 'utf8'), videoId, tag));
  } else {
    appendText(sourcesFile, sourceYaml({ videoId, tag, ...await fetchVideoInfo(videoId) }));
  }
}

async function prepare(clip, workDir) {
  const outDir = path.join(workDir, clip.base);
  const source = await downloadSection({ ...clip, outDir });
  return { outDir, ...await encodeClip({ source, duration: clip.duration, outDir, base: clip.base }) };
}

async function register(clip, { outDir, files }) {
  await ensureSource(clip);
  const dest = path.join(soundsDir, clip.tag);
  fs.mkdirSync(dest, { recursive: true });
  for (const file of files) {
    fs.copyFileSync(path.join(outDir, file), path.join(dest, file));
  }
  appendText(path.join(root, 'dataset/sounds', `${clip.tag}.yml`), clipYaml(clip));
}

async function main() {
  const option = { type: 'string' };
  const { values } = parseArgs({
    options: {
      url: option, start: option, end: option, duration: option, name: option, ruby: option, category: option, tag: option, file: option,
      'new-category': { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || (!values.file && !values.url)) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 1;
    return;
  }
  const clips = await plan(readInputs(values), { allowNewCategory: values['new-category'] });
  for (const c of clips) {
    console.log(`📝 ${c.name}（${c.ruby}） ${c.duration} 秒 [${c.category.join(', ')}] → ${c.fileName}`);
  }
  if (values['dry-run']) {
    return;
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'furen-clip-'));
  const failed = [];
  try {
    // 取得は並べて行い、データへの登録は入力の順に 1 件ずつ行う。
    const results = new Array(clips.length);
    const queue = [...clips.keys()];
    await Promise.all(Array.from({ length: JOBS }, async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        results[i] = await prepare(clips[i], workDir).catch((error) => ({ error }));
        console.log(`${results[i].error ? '❌' : '🎞️'} ${clips[i].name}`);
      }
    }));
    for (const [i, clip] of clips.entries()) {
      try {
        if (results[i].error) {
          throw results[i].error;
        }
        await register(clip, results[i]);
        if (results[i].gain === null) {
          console.warn(`⚠️ 音量を測れないので、そのままにしました: ${clip.name}`);
        }
      } catch (error) {
        failed.push(`${clip.name}: ${error.message}`);
      }
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  if (failed.length < clips.length) {
    buildDataset();
  }
  console.log(`✅ ${clips.length - failed.length} 件を追加しました。npm run dev で聞いて確かめてください`);
  if (failed.length > 0) {
    console.error(`❌ ${failed.length} 件は追加していません\n  ${failed.join('\n  ')}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  });
}
