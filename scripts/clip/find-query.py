"""集めたチャット（Parquet）から、語に合うものと 5 秒ごとの反応の人数を JSON で出す。

標準入力: {"data": <保存先>, "pattern": <探す語>, "reaction": <反応の語>, "laugh": <笑い反応の語>}
"""
import json
import sys

import duckdb

req = json.load(sys.stdin)
data = req["data"]
con = duckdb.connect()


def rows(sql, params):
    cur = con.execute(sql, params)
    names = [d[0] for d in cur.description]
    return [dict(zip(names, r)) for r in cur.fetchall()]


chat = f"{data}/live_chat/*/*.parquet"


def users_by_5sec(pattern):
    return rows(
        """SELECT video_id AS "videoId", (offset_ms // 5000) * 5 AS t, count(DISTINCT author_channel_id) AS users
           FROM read_parquet(?)
           WHERE offset_ms > 0 AND regexp_matches(message, ?)
           GROUP BY 1, 2 ORDER BY 1, 2""",
        [chat, pattern],
    )


out = {
    "videos": rows(
        """SELECT video_id AS "videoId", title, duration_sec AS duration, strftime(published_at, '%Y-%m-%d') AS date
           FROM read_parquet(?) WHERE video_id IN (SELECT DISTINCT video_id FROM read_parquet(?))
           ORDER BY published_at DESC""",
        [f"{data}/videos/*.parquet", chat],
    ),
    "chat": rows(
        """SELECT video_id AS "videoId", offset_ms / 1000.0 AS t, author_channel_id AS "user", message AS text
           FROM read_parquet(?)
           WHERE offset_ms > 0 AND NOT coalesce(is_owner, false) AND regexp_matches(message, ?)
           ORDER BY 1, 2""",
        [chat, req["pattern"]],
    ),
    "reactions": users_by_5sec(req["reaction"]),
    "laughs": users_by_5sec(req["laugh"]),
}
json.dump(out, sys.stdout, ensure_ascii=False)
