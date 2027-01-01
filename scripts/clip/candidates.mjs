// チャットと字幕から候補を選ぶ計算。ファイルや通信には触らない。時刻はすべて動画の先頭からの秒。
import { laughScore } from './laugh.mjs';

const BURST_SEC = 30; // この間に書いた人数を数える
const GAP_SEC = 45; // 同じ探し方の候補どうしの間隔
const DELAY_SEC = 5; // チャットは場面より遅れて書かれる
const HIGHLIGHT_GAP_SEC = 90;
const HIGHLIGHTS = 8; // 1 配信から選ぶ盛り上がりの数
const EDGE_SEC = 120; // 配信の初めと終わりは、あいさつが続くので盛り上がりを見ない
const PER_VIDEO = 2; // 上位を選ぶとき、1 配信からの上限

const groupByVideo = (list) => Map.groupBy(list, (x) => x.videoId);

/** 自動字幕（json3）を、文字ごとの時刻を持つ 1 本の文にする。[音楽] と [拍手] は除く。 */
export function parseCaptions(json3) {
  let text = '';
  const times = [];
  for (const event of json3.events ?? []) {
    for (const seg of event.segs ?? []) {
      const t = (event.tStartMs + (seg.tOffsetMs ?? 0)) / 1000;
      for (const c of (seg.utf8 ?? '').replace(/\s|\[(音楽|拍手)\]/g, '')) {
        text += c;
        for (let i = 0; i < c.length; i++) {
          times.push(t);
        }
      }
    }
  }
  return { text, times };
}

/** [from, to] 秒に話した文。 */
export function speechBetween({ text, times }, from, to) {
  const start = times.findIndex((t) => t >= from);
  const end = times.findLastIndex((t) => t <= to);
  return start < 0 || end < start ? '' : text.slice(start, end + 1);
}

/** 語を言った所。間の空いた別々の発言がつながって語に見えたものは除く。 */
export function findSpeech({ text, times }, pattern) {
  const found = [];
  for (const m of text.matchAll(new RegExp(pattern, 'gu'))) {
    const start = times[m.index];
    const last = times[m.index + m[0].length - 1];
    if (last - start <= 3 && (found.length === 0 || start - found.at(-1).at > GAP_SEC)) {
      // 笑い声と叫び声の印は語ではないので、位置と長さに幅を持たせる。
      const sound = m[0].startsWith('[');
      found.push({ at: start, start: start - (sound ? 2 : 0.5), end: last + (sound ? 3 : 1.5) });
    }
  }
  return found;
}

/** 時刻順のチャットから、短い間に書いた人数が多い順に、離れた山を選ぶ。 */
export function findBursts(messages, minUsers) {
  const windows = messages.map((first, i) => {
    const inside = [];
    for (let j = i; j < messages.length && messages[j].t - first.t <= BURST_SEC; j++) {
      inside.push(messages[j]);
    }
    return { at: first.t, users: new Set(inside.map((m) => m.user)).size, chat: [...new Set(inside.map((m) => m.text))].slice(0, 6) };
  }).filter((w) => w.users >= minUsers).sort((a, b) => b.users - a.users || a.at - b.at);
  const picked = [];
  for (const w of windows) {
    if (picked.every((p) => Math.abs(p.at - w.at) > BURST_SEC + GAP_SEC)) {
      picked.push(w);
    }
  }
  return picked;
}

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** 5 秒ごとの反応の人数から、ふだん（前後 150 秒の中央値）より多い所を選ぶ。 */
export function findHighlights(reactions, duration) {
  const bins = new Array(Math.ceil(duration / 5) + 1).fill(0);
  for (const r of reactions) {
    if (r.t / 5 < bins.length) {
      bins[r.t / 5] = r.users;
    }
  }
  const scored = bins.map((users, i) => ({ at: i * 5, users, lift: users / Math.max(2, median(bins.slice(Math.max(0, i - 30), i + 31))) }))
    .filter((b) => b.users >= 5 && b.lift >= 2 && b.at >= EDGE_SEC && b.at <= duration - EDGE_SEC)
    .sort((a, b) => b.lift * Math.sqrt(b.users) - a.lift * Math.sqrt(a.users));
  const picked = [];
  for (const b of scored) {
    if (picked.length < HIGHLIGHTS && picked.every((p) => Math.abs(p.at - b.at) >= HIGHLIGHT_GAP_SEC)) {
      picked.push(b);
    }
  }
  return picked;
}

/** その場面の後に反応した人数（5 秒ごとの最大）。 */
const reactionAfter = (reactions, at) =>
  Math.max(0, ...reactions.filter((r) => r.t >= at && r.t <= at + 20).map((r) => r.users));

// 発言とチャットの山が同じ場面か。待ち構えて先に書く人もいるので、少し前から見る。
const together = (burst, speech) => burst.at >= speech.at - 15 && burst.at <= speech.at + BURST_SEC;

/**
 * 候補を探す。captions は videoId → parseCaptions の結果。
 * laughs は 5 秒ごとの笑い反応の人数、audio は videoId → 音声の判定値（無くてもよい）。
 * clips は公開済み・下書き・前に選んだ場面（{ videoId, start, end }）で、重なる候補は出さない。
 */
export function findCandidates({ rules, notTalk, videos, chat, reactions, captions, clips, laughs = [], audio = {} }) {
  const chatOf = groupByVideo(chat);
  const reactionsOf = groupByVideo(reactions);
  const clipsOf = groupByVideo(clips);
  const laughsOf = groupByVideo(laughs);
  const out = [];
  for (const video of videos) {
    const { videoId, title, date, duration } = video;
    const messages = chatOf.get(videoId) ?? [];
    const reacted = reactionsOf.get(videoId) ?? [];
    const caption = captions.get(videoId);
    const found = [];
    for (const rule of rules) {
      const spoken = rule.speech && caption ? findSpeech(caption, rule.speech) : [];
      const pattern = rule.chat && new RegExp(rule.chat, 'u');
      const bursts = pattern ? findBursts(messages.filter((m) => pattern.test(m.text)), rule.minUsers) : [];
      for (const s of spoken) {
        const burst = bursts.find((b) => together(b, s));
        if (!burst && reactionAfter(reacted, s.at) < (rule.minReaction ?? 0)) {
          continue;
        }
        found.push({ ...s, category: rule.category, by: 'speech', users: burst?.users ?? 0, chat: burst?.chat ?? [] });
      }
      for (const b of bursts) {
        if (!spoken.some((s) => together(b, s))) {
          found.push({ ...b, category: rule.category, by: 'chat', start: b.at - DELAY_SEC - 5, end: b.at - DELAY_SEC + 3 });
        }
      }
    }
    if (!new RegExp(notTalk, 'u').test(title)) {
      const named = [...found];
      for (const h of findHighlights(reacted, duration)) {
        // カテゴリの分かっている候補と同じ場面は出さない。
        if (named.some((n) => Math.abs(n.at - h.at) <= BURST_SEC)) {
          continue;
        }
        found.push({ at: h.at, users: h.users, category: '', by: 'highlight', chat: [], start: h.at - DELAY_SEC - 5, end: h.at - DELAY_SEC + 3 });
      }
    }
    for (const f of found) {
      const start = Math.max(0, f.start);
      const end = Math.min(duration, f.end);
      if (end <= start || (clipsOf.get(videoId) ?? []).some((c) => c.start < end + 2 && c.end > start - 2)) {
        continue;
      }
      const reaction = reactionAfter(reacted, start);
      out.push({
        ...f, id: `${f.category || 'highlight'}/${videoId}/${Math.floor(f.at)}`, videoId, title, date, start, end, reaction,
        // 目印の語を書いた人は、ただの反応より重く見る。
        score: f.users * (f.by === 'highlight' ? 1 : 3) + reaction,
        laugh: laughScore({ ...f, start, end }, { caption, laughs: laughsOf.get(videoId), audio: audio[videoId] }),
        speech: caption ? speechBetween(caption, start - 5, end + 3).slice(0, 120) : '',
      });
    }
  }
  return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** 文字起こしから目印の語を探し、その発言の範囲とセリフを返す。無ければ null。 */
export function matchTranscript(draft, pattern) {
  const regex = new RegExp(pattern, 'u');
  const [nearest] = draft.transcript.filter((s) => regex.test(s.text) && s.end - s.start <= 15)
    .sort((a, b) => Math.abs(a.start - draft.start) - Math.abs(b.start - draft.start));
  return nearest ? {
    start: Math.max(draft.window.start, nearest.start - 0.1), end: Math.min(draft.window.end, nearest.end + 0.2), name: nearest.text,
  } : null;
}

/** 上から count 件。1 つの配信に偏らず、同じ場面が重ならないように選ぶ。 */
export function pickTop(candidates, count) {
  const picked = [];
  for (const c of candidates) {
    const same = picked.filter((p) => p.videoId === c.videoId);
    if (picked.length < count && same.length < PER_VIDEO && same.every((p) => p.start > c.end || p.end < c.start)) {
      picked.push(c);
    }
  }
  return picked;
}
