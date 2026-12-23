#!/usr/bin/env node
// クリップを追加する。区間の取得、mp3・mp4 の作成、YAML と JSON の更新まで行う。使い方は scripts/clip/README.md。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildDataset } from '../create_button_element/build-dataset.mjs';
import { downloadSection, encodeClip } from './media.mjs';
import { planClips, readInputs, registerClip } from './store.mjs';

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

async function prepare(clip, workDir) {
  const outDir = path.join(workDir, clip.base);
  const source = await downloadSection({ ...clip, outDir });
  return { outDir, ...await encodeClip({ source, duration: clip.duration, outDir, base: clip.base }) };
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
  const clips = await planClips(readInputs(values), { allowNewCategory: values['new-category'] });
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
        await registerClip(clip, results[i]);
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
