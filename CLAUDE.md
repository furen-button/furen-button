# CLAUDE.md

フレン・E・ルスタリオさんのボイスをボタンで再生する Web アプリ「フレンボタン」。

## フォルダ構成

- `src/` … アプリ本体（React + TypeScript + Vite）
- `dataset/` … データの正本
  - `sounds/<tag>.yml` … クリップの定義
  - `sources.yml` … 元動画の一覧。`tag` でクリップと結び付く
  - `rss.yml` … 更新情報
- `public/` … 公開するファイル。`sounds/<tag>/` に音声と動画、`dataset/` にアプリ用の JSON
- `scripts/` … データの作成・変換。クリップの追加は `scripts/clip/`
- `functions/` … Firebase Functions
- `drafts/` … クリップの下書き（Git 管理外）
- `cache/` … 候補探しで集めたチャットと字幕（Git 管理外）

## データの決まり

- `public/dataset/sounds.json` と `categories.json` は `npm run build:dataset`、`public/feed.rss` と `feed.json` は `npm run build:rss` で作る。直接編集しない。例外はカテゴリの説明文で、`categories.json` が正本。
- 公開したクリップの `fileName` は変えない。再生数がこの名前に紐づいている。
- `durationTime` は長さ。終了時刻ではない。
- `dataset/sources.yml`、`dataset/videolists/`、`public/dataset/videos.json` は GitHub Actions が毎日更新する。手で変えるのは `sources.yml` の `tag` と、一覧に無い動画の追加だけ。

## クリップの追加

- 公開データへの登録は、必ず人が確認画面（`npm run clip:review`）で聞いて採用する。
- Claude が行うのは、`npm run clip:find`（候補探し）と `npm run clip:draft` で下書きを作るところまで。採用の操作と `npm run clip:add` は行わない。

## Git

- main に入ると GitHub Pages に自動で公開される。main に直接コミットせず、ブランチで作業する。
- コミット、PR の作成、マージは、それぞれ頼まれたときだけ行う。
- コミットメッセージは `.github/commit-instructions.md` に従う。絵文字は使わない。

## ドキュメント

- 手順書（README.md、scripts/ 以下の README.md、doc/ など）は、頼まれない限り追加・更新しない。
