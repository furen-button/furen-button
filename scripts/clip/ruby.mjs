// セリフから読み（ひらがな）を作る。
import path from 'node:path';
import { createRequire } from 'node:module';
import kuromoji from 'kuromoji';

const require = createRequire(import.meta.url);
let tokenizer;

function getTokenizer() {
  tokenizer ??= new Promise((resolve, reject) => {
    const dicPath = path.join(path.dirname(require.resolve('kuromoji/package.json')), 'dict');
    kuromoji.builder({ dicPath }).build((error, built) => (error ? reject(error) : resolve(built)));
  });
  return tokenizer;
}

// 数字・英字は、辞書に読みがあっても書いてあるままにする。
function reading({ surface_form: surface, reading: kana }) {
  const text = /[\p{Number}\p{Script=Latin}]/u.test(surface) || !kana || kana === '*' ? surface : kana;
  return text.replace(/[ァ-ヶ]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

export async function toRuby(text) {
  // 半角カナは辞書に無いので全角にする。
  const input = text.replace(/[\uFF61-\uFF9F]+/gu, (run) => run.normalize('NFKC'));
  return (await getTokenizer()).tokenize(input).map(reading).join('')
    .replace(/[\p{Punctuation}\p{Symbol}\p{Separator}\p{Other}\p{Mark}\s]/gu, '');
}
