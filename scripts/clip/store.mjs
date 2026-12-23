// クリップの検査と登録。clip:add と確認画面の両方から使う。
import fs from 'node:fs';
import path from 'node:path';
import { FAILSAFE_SCHEMA, load } from 'js-yaml';
import { loadSounds, loadSources, root } from '../create_button_element/build-dataset.mjs';
import { appendText, clipBaseName, clipYaml, normalizeClip, resolveTag, setSourceTag, sourceYaml } from './clip.mjs';
import { fetchVideoInfo } from './media.mjs';
import { toRuby } from './ruby.mjs';

// 「game,waraigoe」のように、つながって 1 つになった誤りは除く。
export const loadCategories = (base = root) => Object.keys(JSON.parse(fs.readFileSync(path.join(base, 'public/dataset/categories.json'), 'utf8')))
  .filter((name) => /^[\w-]+$/.test(name));

/** コマンドの引数か、--file の一覧を、入力の配列にする。 */
export function readInputs(values) {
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
export async function planClips(inputs, { allowNewCategory = false, base: repo = root } = {}) {
  const sources = loadSources(repo);
  const categories = new Set(loadCategories(repo));
  const used = new Set(loadSounds(repo).map((s) => s.fileName));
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
async function ensureSource({ videoId, tag }, repo) {
  const sourcesFile = path.join(repo, 'dataset/sources.yml');
  const source = loadSources(repo).find((s) => s.url === `https://www.youtube.com/watch?v=${videoId}`);
  if (source?.tag) {
    return;
  }
  if (source) {
    fs.writeFileSync(sourcesFile, setSourceTag(fs.readFileSync(sourcesFile, 'utf8'), videoId, tag));
  } else {
    appendText(sourcesFile, sourceYaml({ videoId, tag, ...await fetchVideoInfo(videoId) }));
  }
}

/** 作ったファイルを公開用のフォルダに置き、YAML に足す。JSON は buildDataset で作り直す。 */
export async function registerClip(clip, { outDir, files }, repo = root) {
  await ensureSource(clip, repo);
  const dest = path.join(repo, 'public/sounds', clip.tag);
  fs.mkdirSync(dest, { recursive: true });
  for (const file of files) {
    fs.copyFileSync(path.join(outDir, file), path.join(dest, file));
  }
  appendText(path.join(repo, 'dataset/sounds', `${clip.tag}.yml`), clipYaml(clip));
}
