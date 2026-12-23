#!/usr/bin/env node
// 下書きを確かめて採用する画面を、手元だけで開くサーバ。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { root } from '../create_button_element/build-dataset.mjs';
import { adoptDraft, deleteDraft, draftDir, extendDraft, listDrafts, saveDraft } from './drafts.mjs';
import { toRuby } from './ruby.mjs';
import { loadCategories } from './store.mjs';

const PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'review.html');
const MAX_BODY = 100_000;

async function readBody(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > MAX_BODY) {
      throw new Error('送られたデータが大きすぎます');
    }
  }
  return JSON.parse(text);
}

export function createReviewServer(base = root) {
  // データを書く処理は 1 件ずつ順に行う。
  let last = Promise.resolve();
  const inOrder = (task) => {
    const result = last.then(task);
    last = result.catch(() => {});
    return result;
  };
  const extending = new Set();
  const actions = {
    save: ({ id, ...changes }) => inOrder(() => saveDraft(id, changes, base)),
    adopt: ({ id }) => inOrder(() => {
      if (extending.has(id)) {
        throw new Error('動画を取り直しています。終わってから採用してください');
      }
      return adoptDraft(id, base);
    }),
    delete: ({ id }) => inOrder(() => {
      if (extending.has(id)) {
        throw new Error('動画を取り直しています。終わってから削除してください');
      }
      return deleteDraft(id, base);
    }),
    // 取得は長いので、ほかの操作を待たせない。
    extend: async ({ id, side }) => {
      if (extending.has(id)) {
        throw new Error('もう取り直しています');
      }
      extending.add(id);
      try {
        return await extendDraft(id, side, base);
      } finally {
        extending.delete(id);
      }
    },
    ruby: async ({ name }) => ({ ruby: await toRuby(String(name ?? '')) }),
  };

  return http.createServer(async (req, res) => {
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(type.startsWith('application/json') ? JSON.stringify(body ?? {}) : body);
    };
    try {
      // ほかのサイトのページから操作されないようにする。
      const host = req.headers.host ?? '';
      if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) {
        return send(403, { error: 'この名前では開けません' });
      }
      const { pathname } = new URL(req.url, `http://${host}`);
      if (req.method === 'GET' && pathname === '/') {
        return send(200, fs.readFileSync(PAGE), 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && pathname === '/api/drafts') {
        return send(200, { drafts: listDrafts(base), categories: loadCategories(base) });
      }
      const video = pathname.match(/^\/video\/([\w-]+)$/);
      if (req.method === 'GET' && video) {
        return send(200, fs.readFileSync(path.join(draftDir(video[1], base), 'source.mp4')), 'video/mp4');
      }
      const action = pathname.match(/^\/api\/(\w+)$/)?.[1];
      if (req.method === 'POST' && Object.hasOwn(actions, action)) {
        if (req.headers.origin !== `http://${host}` || !req.headers['content-type']?.startsWith('application/json')) {
          return send(403, { error: 'この画面からだけ操作できます' });
        }
        return send(200, await actions[action](await readBody(req)));
      }
      return send(404, { error: 'ありません' });
    } catch (error) {
      return send(error.code === 'ENOENT' ? 404 : 400, { error: error.message });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { port: { type: 'string', default: '5190' } } });
  const server = createReviewServer();
  server.on('error', (error) => {
    console.error(error.code === 'EADDRINUSE' ? `❌ ポート ${values.port} は使用中です。--port で変えてください` : `❌ ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(Number(values.port), '127.0.0.1', () => {
    console.log(`📋 下書き ${listDrafts().length} 件: http://localhost:${values.port}/ （終わるときは Ctrl+C）`);
  });
}
