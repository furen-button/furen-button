#!/usr/bin/env node
// クリップの下書きを作る。公開用のデータには書かない。使い方は scripts/clip/README.md。
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { EXTEND_SEC, deleteDraft, draftDir, extendDraft, listDrafts, makeDrafts, normalizeDraft, rangeFromLines, readDraft, saveDraft, transcribeDrafts } from './drafts.mjs';
import { formatTime, parseTime } from './clip.mjs';
import { loadCategories, readInputs } from './store.mjs';

const USAGE = `使い方:
  npm run clip:draft -- --url <URL> --start <時刻> [--end <時刻>] [--name <セリフ>] [--category <カテゴリ,...>]
  npm run clip:draft -- --file <一覧.yml>

  書き方は clip:add と同じ。url と start（または URL の t=）だけでもよい。
  --no-transcribe  文字起こしをしない

  npm run clip:draft -- --list                          下書きと文字起こしを見る（* は今の範囲に入る行）
  npm run clip:draft -- --edit=<ID> --lines 3-4         文字起こしの 3〜4 行目に範囲とセリフを合わせる
  npm run clip:draft -- --edit=<ID> [--start <時刻>] [--end <時刻>] [--name <セリフ>] [--ruby <読み>] [--category <カテゴリ,...>] [--note <メモ>]
  npm run clip:draft -- --edit=<ID> --extend before     取ってある動画を前（before）か後ろ（after）に ${EXTEND_SEC} 秒広げる
  npm run clip:draft -- --remove=<ID>                   下書きを消す

  できたら npm run clip:review で確かめて採用する。`;

function printDrafts(ids) {
  for (const d of listDrafts().filter((x) => !ids || ids.includes(x.id))) {
    console.log(`${d.id}  [${d.category.join(', ')}] ${d.name || '（セリフなし）'}  ${formatTime(d.start)}〜${formatTime(d.end)}`);
    console.log(`  ${d.title}`);
    if (d.overlaps.length > 0) {
      console.log(`  ⚠️ 公開済みと重なる: ${d.overlaps.join(' / ')}`);
    }
    if (d.note) {
      console.log(`  メモ: ${d.note}`);
    }
    for (const [i, s] of d.transcript.entries()) {
      console.log(`  ${s.start < d.end && s.end > d.start ? '*' : ' '}${String(i + 1).padStart(3)} ${formatTime(s.start)}〜${formatTime(s.end)} ${s.text}`);
    }
  }
}

function editDraft(values) {
  const draft = readDraft(values.edit);
  const next = { ...draft };
  if (values.lines) {
    const [first, last = first] = values.lines.split('-').map(Number);
    Object.assign(next, rangeFromLines(draft, first, last));
  }
  if (values.start) {
    next.start = parseTime(values.start);
  }
  if (values.end) {
    next.end = parseTime(values.end);
  }
  if (values.category !== undefined) {
    next.category = values.category.split(',').map((c) => c.trim()).filter(Boolean);
    const unknown = next.category.filter((c) => !loadCategories().includes(c));
    if (unknown.length > 0) {
      throw new Error(`知らないカテゴリです: ${unknown.join(', ')}`);
    }
  }
  next.name = values.name ?? next.name;
  next.ruby = values.ruby ?? (next.name === draft.name ? draft.ruby : ''); // セリフを変えたら、前の読みは使わない
  next.note = values.note ?? next.note;
  const saved = saveDraft(values.edit, next);
  console.log(`✏️ ${saved.id} [${saved.category.join(', ')}] ${saved.name}  ${formatTime(saved.start)}〜${formatTime(saved.end)}（${(saved.end - saved.start).toFixed(2)} 秒）`);
}

async function main() {
  const option = { type: 'string' };
  const { values } = parseArgs({
    options: {
      url: option, start: option, end: option, duration: option, name: option, ruby: option, category: option, tag: option, note: option, file: option,
      edit: option, lines: option, extend: option, remove: option, list: { type: 'boolean' },
      'no-transcribe': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.list) {
    printDrafts();
    return;
  }
  if (values.edit) {
    if (values.extend === undefined) {
      editDraft(values);
    } else if (['before', 'after'].includes(values.extend)) {
      await extendDraft(values.edit, values.extend);
      await transcribeDrafts([values.edit]);
      printDrafts([values.edit]);
    } else {
      throw new Error('--extend は before か after です');
    }
    return;
  }
  if (values.remove) {
    deleteDraft(values.remove);
    console.log(`🗑️ ${values.remove} を消しました`);
    return;
  }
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
  const { made, failed } = await makeDrafts([...drafts.values()], { transcribe: !values['no-transcribe'] });
  if (failed.length > 0) {
    process.exitCode = 1;
  }
  console.log(`✅ 下書き ${made.length} 件を作りました。npm run clip:review で確かめてください`);
}

await main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
});
