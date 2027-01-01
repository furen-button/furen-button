// カテゴリごとの探し方。
//   speech … 本人の発言（自動字幕）に出る語。範囲もその語に合わせる
//            自動字幕は笑い声と叫び声を [笑い] [叫び声] と書く
//   minReaction … 発言だけで候補にするときの、反応した人数の下限（よく出る語に付ける）
//   chat   … チャットに書かれる語。minUsers は 30 秒の間に書いた人数の下限
// chat は DuckDB（RE2）と JS の両方で使うので、先読みなどは書かない。:_みてるよ: などはチャンネルの専用スタンプ。
export const RULES = [
  { category: 'miteruyo', speech: '見てるよ|みてるよ|こんたりお', chat: ':_みてるよ:', minUsers: 8 },
  { category: 'maikka', speech: 'ま[ぁあ]?、?い[いっ]か', chat: ':_まいっか:', minUsers: 3 },
  { category: 'lucky', speech: 'ラッキー', chat: ':_らっきー:|ラッキー', minUsers: 3 },
  { category: 'nanikore', speech: '(なに|何)これ', minReaction: 15 },
  { category: 'waraigoe', speech: '\\[笑い\\]', minReaction: 15, chat: '笑い(声|方)|笑いかた|わらいごえ', minUsers: 4 },
  { category: 'sokuochi', chat: '即落ち|即堕ち|[2２]コマ|フラグ(回収|だ|か|が|立|た|建|は|やめ|しか|[？?wｗぅ]|$)', minUsers: 4 },
  { category: 'outa', chat: 'お歌|おうた|鼻歌|歌詞|歌(う|っ|わ)|(変|陽気|なん|何|なに)(な|の)歌', minUsers: 8 },
  { category: 'koemane', chat: 'モノマネ|ものまね|声真似|声マネ|似てる|再現度', minUsers: 4 },
  { category: 'damage', speech: '\\[叫び声\\]', minReaction: 10, chat: ':_やだやだ:|悲鳴|断末魔', minUsers: 8 },
  { category: 'meigen', speech: '正論ティー', chat: '名言|迷言|:_せいろん:', minUsers: 3 },
  { category: 'sensitive', chat: 'センシティブ|えっち|エッチ|すけべ|スケベ', minUsers: 4 },
  { category: 'intonation', chat: 'なまり|訛|方言|イントネ|コーヴァス(語|弁)', minUsers: 3 },
  { category: 'clear', chat: 'ナイス|クリアおめ|勝った', minUsers: 25 },
];

// 盛り上がりを見るための反応。配信の初めと終わりのあいさつは入れない。
export const REACTION = '草|[wｗ]{2,}|[wｗ]$|笑|かわい|可愛|！？|？！|[!！]{3,}|すご|天才|えっ|ええ|:_(てんさい|びっくり|はくしゅ|やだやだ|なんっ|ちゅっ|きゅん|キレそう|ぽんこつ|どゆこと):';

// 笑い声らしさを見るための、笑いの反応。
export const LAUGH = '草|[wｗ]{2,}|[wｗ]$|笑';

// 流している映像や曲への反応が多いので、盛り上がりは見ない配信。
export const NOT_TALK = '同時視聴|歌枠|ライブ|LIVE|3D';
