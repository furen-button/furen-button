#!/usr/bin/env node
// dataset/sounds/*.yml と dataset/sources.yml から、アプリ用の JSON を作る。
//   public/dataset/sounds.json     … ボタンの一覧
//   public/dataset/categories.json … カテゴリの一覧（説明は既存の値を残す）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAILSAFE_SCHEMA, load } from 'js-yaml';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// 日付や数値に見える文字列を変換させない。
const loadYaml = (file) => load(fs.readFileSync(file, 'utf8'), { schema: FAILSAFE_SCHEMA });

export const loadSources = (base = root) => loadYaml(path.join(base, 'dataset/sources.yml')).sources;

export function loadSounds(base = root) {
  const dir = path.join(base, 'dataset/sounds');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.yml')).sort()
    .flatMap((f) => loadYaml(path.join(dir, f)) ?? []);
}

// 文字コード順（UTF-8 のバイト順）。
const compare = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// 公開日時を UTC の日付にする。
const toDate = (publishedAt) => publishedAt.slice(0, 10);

export function buildSounds(sounds, sources, exists) {
  const byTag = new Map(sources.filter((s) => s.tag).map((s) => [s.tag, s]));
  return [...sounds]
    .sort((a, b) => compare(a.ruby, b.ruby) || compare(a.fileName, b.fileName))
    .map((sound) => {
      const source = byTag.get(sound.source);
      if (!source) {
        throw new Error(`dataset/sources.yml に tag「${sound.source}」がありません（${sound.fileName}）`);
      }
      const variant = (suffix) => {
        const name = sound.fileName.replace(/\.mp3$/, suffix);
        return exists(name) ? name : '';
      };
      return {
        name: sound.name,
        ruby: sound.ruby,
        fileName: sound.fileName,
        normalizedFileName: variant('-normalized.mp3'),
        movieFileName: variant('-scaled.mp4'),
        sourceDate: toDate(source.publishedAt),
        sourceName: source.title,
        sourceUrl: source.url,
        category: sound.category.join(','),
        clipUrl: sound.clipUrl,
      };
    });
}

export function buildCategories(sounds, current) {
  const names = new Set([...Object.keys(current), ...sounds.flatMap((s) => s.category).filter(Boolean)]);
  return Object.fromEntries([...names].sort(compare).map((n) => [n, current[n] ?? { description: '' }]));
}

export function buildDataset(base = root) {
  const sounds = loadSounds(base);
  const out = path.join(base, 'public/dataset');
  const categoriesFile = path.join(out, 'categories.json');
  const exists = (name) => fs.existsSync(path.join(base, 'public/sounds', name));
  const soundsJson = buildSounds(sounds, loadSources(base), exists);
  const categories = buildCategories(sounds, JSON.parse(fs.readFileSync(categoriesFile, 'utf8')));
  fs.writeFileSync(path.join(out, 'sounds.json'), JSON.stringify(soundsJson, null, 2));
  fs.writeFileSync(categoriesFile, JSON.stringify(categories, null, 2));
  return soundsJson.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`✅ ボタン ${buildDataset()} 件のデータを更新しました`);
}
