# クリップの追加

- 範囲やセリフを画面で確かめながら足す → [下書きと確認画面](#下書きと確認画面)
- 範囲もセリフも決まっている → [直接足す](#直接足す)

## 下書きと確認画面

```bash
npm run clip:draft -- --url "https://www.youtube.com/watch?v=SpsS5X_DUjE" --start 0:01:24
npm run clip:review
```

1. `clip:draft` が範囲の前後 10 秒まで動画を取り、文字起こしをして `drafts/` に置く。必要なのは URL と開始時刻だけ。`--file` で一覧も渡せる（項目は下の表と同じ。`note` にメモを書ける）。
2. `clip:review` が http://localhost:5190/ に確認画面を開く。文字起こしの語を押すと範囲とセリフが入る。波形の端をドラッグして直し、カテゴリを選ぶ。
3. 「採用する」を押したものだけが、公開用のデータに入る。

- 直した内容は自動で保存する。`drafts/` は Git 管理外で、採用か削除をすると消える。
- 文字起こしには `whisper` コマンドを使う。無ければ文字起こしなしで下書きを作る。時刻と語は目安なので、必ず聞いて直す。モデルは環境変数 `WHISPER_MODEL`（既定は turbo）。
- 新しいカテゴリは画面では作れない。「直接足す」の `--new-category` を使う。

## 直接足す

YouTube の URL と時刻を渡すと、次のことをまとめて行う。

1. 動画の必要な区間だけを取得する
2. `public/sounds/<tag>/` に mp3、音量を揃えた mp3、240p の mp4 を作る
3. `dataset/sounds/<tag>.yml` に 1 件足し、`dataset/sources.yml` の動画に tag を付ける
4. `public/dataset/sounds.json` と `categories.json` を作り直す

`npm install` のほかに、yt-dlp と ffmpeg (ffprobe を含む) が必要。

### 1 件ずつ

```bash
npm run clip:add -- --url "https://www.youtube.com/watch?v=SpsS5X_DUjE" --start 0:01:23.466 --end 0:01:27.816 --name "見てるよ〜" --category miteruyo
```

### まとめて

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

### 項目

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
