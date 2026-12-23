#!/usr/bin/env node
// dataset/rss.yml から public/feed.rss と、アプリ用の public/feed.json を作る。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAILSAFE_SCHEMA, load } from 'js-yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LINK = 'https://furen-button.github.io/furen-button/';

const escapeXml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// 日付（YYYY-MM-DD）を日本時間 0 時の RFC 822 形式にする。
function pubDate(date) {
  const [weekday, day, month, year] = new Date(`${date}T00:00:00Z`).toUTCString().replace(',', '').split(' ');
  return `${weekday}, ${day} ${month} ${year} 00:00:00 +0900`;
}

const itemXml = (item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.url)}</link>
      <pubDate>${pubDate(item.updated)}</pubDate>
      <dc:date>${item.updated}T00:00:00+09:00</dc:date>
    </item>
`;

const items = load(fs.readFileSync(path.join(root, 'dataset/rss.yml'), 'utf8'), { schema: FAILSAFE_SCHEMA });
// 新しい順。同じ日のものは後に書いたものから。
const newest = items.map((item, i) => ({ item, i }))
  .sort((a, b) => b.item.updated.localeCompare(a.item.updated) || b.i - a.i)
  .map(({ item }) => item);

fs.writeFileSync(path.join(root, 'public/feed.rss'), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
  xmlns:content="http://purl.org/rss/1.0/modules/content/"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
  xmlns:trackback="http://madskills.com/public/xml/rss/module/trackback/">
  <channel>
    <title>フレンボタン</title>
    <link>${LINK}</link>
    <description>コーヴァス帝国から来た女騎士フレン・E・ルスタリオさんのボイス切り抜きをまとめます。</description>
${newest.map(itemXml).join('')}  </channel>
</rss>`);
fs.writeFileSync(path.join(root, 'public/feed.json'), JSON.stringify(items, null, 2));
