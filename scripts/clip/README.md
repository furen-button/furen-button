# クリップの追加

YouTube の URL と時刻を渡すと、次のことをまとめて行う。

1. 動画の必要な区間だけを取得する
2. `public/sounds/<tag>/` に mp3、音量を揃えた mp3、240p の mp4 を作る
3. `dataset/sounds/<tag>.yml` に 1 件足し、`dataset/sources.yml` の動画に tag を付ける
4. `public/dataset/sounds.json` と `categories.json` を作り直す

`npm install` のほかに、yt-dlp と ffmpeg (ffprobe を含む) が必要。

## 1 件ずつ

```bash
npm run clip:add -- --url "https://www.youtube.com/watch?v=SpsS5X_DUjE" --start 0:01:23.466 --end 0:01:27.816 --name "見てるよ〜" --category miteruyo
```

## まとめて

```yaml
# clips.yml
- url: https://www.youtube.com/watch?v=SpsS5X_DUjE
  start: "0:01:23.466"
  end: "0:01:27.816"
  name: 見てるよ〜
  category: [miteruyo]
- url: https://www.youtube.com/watch?v=SpsS5X_DUjE&t=77
  duration: "0.9"
  name: ちら
  category: tira, emotions
```

```bash
npm run clip:add -- --file clips.yml
```

## 項目

| 項目 | 内容 |
|---|---|
| `url` | YouTube の URL か動画 ID |
| `start` | 開始時刻。`1:23:45.678`、`83.5`、`1h2m3s` の形。URL に `t=` があれば省ける |
| `end` / `duration` | 終了時刻か長さのどちらか一方。長さは 0.2〜60 秒 |
| `name` | セリフ |
| `ruby` | 読み。省くと自動で作る。誤りがあれば書く |
| `category` | カテゴリ。複数ならカンマ区切り。新しい名前には `--new-category` が要る |
| `tag` | フォルダ名。省くと動画 ID。既に tag のある動画はそれを使う |

- `--dry-run` を付けると、検査と読みの確認だけをして何も書かない。
- 入力に 1 件でも誤りがあれば、何も書かずに止まる。取得に失敗したものは飛ばして、残りを追加する。
- ファイル名は `<動画 ID>-<開始ミリ秒>`。再生数がこの名前に紐づくので、追加した後は変えない。
- 追加したら `npm run dev` で聞いて確かめてからコミットする。main に入ると公開される。

YAML を手で直したときは `npm run build:dataset` で JSON を作り直す。
