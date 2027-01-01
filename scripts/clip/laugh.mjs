// 候補の笑い声らしさ（0〜1）の計算。ファイルや通信には触らない。時刻はすべて動画の先頭からの秒。
const BEFORE_SEC = 3; // 候補の範囲から、前後にこれだけ広げて見る
const AFTER_SEC = 7;
const CHAT_SEC = 20; // チャットは遅れて書かれるので、場面の後を長めに見る
const LEAD_SEC = 3; // [笑い] の直前の発言を見る長さ
const LEAD_CHARS = 12; // 直前にこれだけ話していれば、発言が主役とみなす
const USUAL_SEC = 150; // ふだんの笑い反応は前後この秒数で見る

// それぞれ、この値で満点にする。重みの合計は 1。採用済みの場面で測れたら見直す目安の値。
const PARTS = {
  marks: { full: 3, weight: 0.2 }, // 字幕の [笑い] の数
  alone: { full: 5, weight: 0.3 }, // [笑い] の後、次の発言までの秒数。話の途中で少し笑うだけなら短い
  clear: { full: 1, weight: 0.25 }, // [笑い] の直前に発言が無いほど 1 に近い。発言が主役の場面を下げる
  laughs: { full: 12, weight: 0.15 }, // 笑い反応の人数が、ふだんの何倍か
  named: { full: 8, weight: 0.1 }, // 「笑い声」などと書いた人数
};
const AUDIO_WEIGHT = 0.7; // 音声の判定値があるときの、その重み

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** [笑い] の数と、いちばん長く続く [笑い] の、後に発言が無い秒数と直前の発言の少なさ。 */
export function laughMarks({ text, times }, from, to) {
  // 続けて付く [叫び声] や [息をのむ音] などの印は、発言とみなさない。
  const marks = [...text.matchAll(/\[笑い\](?=((?:\[[^\]]*\])*))/g)]
    .map((m) => ({ index: m.index, at: times[m.index], next: times[m.index + m[0].length + m[1].length] ?? Infinity }))
    .filter((m) => m.at >= from && m.at <= to)
    .map((m) => ({ ...m, alone: Math.min(PARTS.alone.full, m.next - m.at) }));
  if (marks.length === 0) {
    return { marks: 0, alone: 0, clear: 0 };
  }
  const main = marks.reduce((a, b) => (b.alone > a.alone ? b : a));
  const first = times.findIndex((t) => t >= main.at - LEAD_SEC);
  const lead = text.slice(first, main.index).replace(/\[[^\]]*\]|[、。?？!！]/g, '').length;
  return { marks: marks.length, alone: main.alone, clear: Math.max(0, 1 - lead / LEAD_CHARS) };
}

/** 場面の後の笑い反応（5 秒ごとの人数）が、ふだんの何倍か。ふだんと同じなら 0、少人数の揺れは数えない。 */
export function laughLift(laughs, at) {
  const near = new Map(laughs.filter((r) => Math.abs(r.t - at) <= USUAL_SEC).map((r) => [r.t, r.users]));
  const peak = Math.max(0, ...[...near].filter(([t]) => t >= at && t <= at + CHAT_SEC).map(([, users]) => users));
  const first = Math.max(0, Math.ceil((at - USUAL_SEC) / 5));
  const last = Math.floor((at + USUAL_SEC) / 5);
  const usual = median(Array.from({ length: last - first + 1 }, (_, i) => near.get((first + i) * 5) ?? 0));
  const lift = peak / Math.max(2, usual);
  return lift > 1 ? lift : 0;
}

/** 音声の判定値（{ start, end, score }、score は 0〜1）のうち、候補に重なる最大。判定していなければ null。 */
export function audioScore(segments, from, to) {
  const scores = segments.filter((s) => s.start < to && s.end > from).map((s) => s.score);
  return scores.length > 0 ? Math.max(...scores) : null;
}

/** 候補の笑い声らしさ。laughs と audio は、その候補の配信の分だけを渡す。 */
export function laughScore(candidate, { caption, laughs = [], audio = [] }) {
  const from = candidate.start - BEFORE_SEC;
  const to = candidate.end + AFTER_SEC;
  const values = {
    ...(caption ? laughMarks(caption, from, to) : { marks: 0, alone: 0, clear: 0 }),
    laughs: laughLift(laughs, candidate.start),
    named: candidate.category === 'waraigoe' ? candidate.users : 0,
  };
  const known = Object.entries(PARTS).reduce((sum, [key, { full, weight }]) => sum + weight * Math.min(1, values[key] / full), 0);
  const heard = audioScore(audio, from, to);
  return { score: heard === null ? known : AUDIO_WEIGHT * heard + (1 - AUDIO_WEIGHT) * known, ...values, audio: heard };
}

/** 笑い声らしい順。同じなら元の順（反応の多い順）。 */
export const sortByLaugh = (candidates) => [...candidates].sort((a, b) => b.laugh.score - a.laugh.score);

/** 採用済みの場面が、並べた候補の何番目に来るか。候補に無ければ null。 */
export const ranksOf = (candidates, clips) => clips.map((clip) => {
  const index = candidates.findIndex((c) => c.videoId === clip.videoId && c.start < clip.end + 2 && c.end > clip.start - 2);
  return index < 0 ? null : index + 1;
});
