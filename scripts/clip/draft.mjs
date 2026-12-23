#!/usr/bin/env node
// クリップの下書きを作る。公開用のデータには書かない。使い方は scripts/clip/README.md。
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { createDraft, draftDir, normalizeDraft, transcribeDrafts } from './drafts.mjs';
import { loadCategories, readInputs } from './store.mjs';

const JOBS = 3; // 同時に取る本数。増やすと YouTube に止められやすい
const USAGE = `使い方:
  npm run clip:draft -- --url <URL> --start <時刻> [--end <時刻>] [--name <セリフ>] [--category <カテゴリ,...>]
  npm run clip:draft -- --file <一覧.yml>

  書き方は clip:add と同じ。url と start（または URL の t=）だけでもよい。
  --no-transcribe  文字起こしをしない

  できたら npm run clip:review で確かめて採用する。`;

async function main() {
  const option = { type: 'string' };
  const { values } = parseArgs({
    options: {
      url: option, start: option, end: option, duration: option, name: option, ruby: option, category: option, tag: option, note: option, file: option,
      'no-transcribe': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || (!values.file && !values.url)) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 1;
    return;
  }
  const categories = loadCategories();
  const errors = [];
  const drafts = new Map();
  for (const [i, input] of readInputs(values).entries()) {
    try {
      const draft = normalizeDraft(input ?? {}, categories);
      if (fs.existsSync(draftDir(draft.id))) {
        console.log(`⏭️ もう下書きがあります: ${draft.id}`);
      } else {
        drafts.set(draft.id, draft);
      }
    } catch (error) {
      errors.push(`${i + 1} 件目: ${error.message}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`入力に誤りがあります。何も作っていません。\n  ${errors.join('\n  ')}`);
  }
  const queue = [...drafts.values()];
  const made = [];
  await Promise.all(Array.from({ length: JOBS }, async () => {
    for (let draft = queue.shift(); draft; draft = queue.shift()) {
      try {
        await createDraft(draft);
        made.push(draft.id);
        console.log(`🎞️ ${draft.id} ${draft.name}`);
      } catch (error) {
        console.error(`❌ ${draft.id}: ${error.message}`);
        process.exitCode = 1;
      }
    }
  }));
  if (made.length > 0 && !values['no-transcribe']) {
    console.log('🎤 文字起こしをしています');
    await transcribeDrafts(made).catch((error) => console.warn(`⚠️ 文字起こしはできませんでした（下書きは使えます）: ${error.message}`));
  }
  console.log(`✅ 下書き ${made.length} 件を作りました。npm run clip:review で確かめてください`);
}

await main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
});
