// Names as text, for screening (D307): Latin letters folded to plain ASCII, other scripts
// transliterated to Latin by recognised schemes, and a consonant skeleton for matching across
// scripts that do not write short vowels. Pure.
//
// - Latin: Unicode compatibility decomposition, accents dropped, the letters with no
//   decomposition mapped by hand (ß ss, æ ae, ø o, ł l, đ d, þ th, ı i, œ oe, ð d).
// - Cyrillic: ICAO 9303 (the scheme of passports' machine-readable zones), with Ukrainian's г
//   as h where the name is Ukrainian (it has і, ї, є or ґ), and the Serbian and Macedonian
//   letters.
// - Greek: ELOT 743, with ου as ou.
// - Arabic, Persian and Urdu: their consonants (short vowels are not written, so the text gives
//   none; the long vowels as a, u, i), harakat dropped.
// - Hebrew: its consonants, vowel points dropped.
// - Armenian (ISO 9985, simplified), Georgian (the national system).
// - Korean: Hangul syllables by Revised Romanization, composed from their jamo.
// - Japanese kana by Hepburn, with the small tsu doubling and the long-vowel mark.
// - Han characters (Chinese, Japanese kanji) are not transliterated: they would need a reading
//   dictionary. A name in them matches only another in them, or the Latin form a list gives.
//
// The consonant skeleton drops vowels (a e i o u y w) after the first letter, writes the
// common digraphs as one sound, and collapses doubled letters: Mohammed, Muhammad and محمد all
// give mhmd. Used beside the phonetic code, never alone.

export type Script = 'latin' | 'cyrillic' | 'greek' | 'arabic' | 'hebrew' | 'armenian' | 'georgian' | 'hangul' | 'kana' | 'han' | 'other';

const RANGES: [Script, RegExp][] = [
  ['cyrillic', /[Ѐ-ԯ]/], ['greek', /[Ͱ-Ͽἀ-῿]/], ['arabic', /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/],
  ['hebrew', /[֐-׿]/], ['armenian', /[԰-֏]/], ['georgian', /[Ⴀ-ჿ]/], ['hangul', /[가-힯ᄀ-ᇿ㄰-㆏]/],
  ['kana', /[぀-ヿ]/], ['han', /[一-鿿㐀-䶿]/], ['latin', /[A-Za-zÀ-ɏ]/],
];

/** The script most of a text's letters are in. */
export function scriptOf(text: string): Script {
  const counts = new Map<Script, number>();
  for (const ch of text) {
    const found = RANGES.find(([, re]) => re.test(ch))?.[0];
    if (found !== undefined) counts.set(found, (counts.get(found) ?? 0) + 1);
  }
  let best: Script = 'other';
  let most = 0;
  for (const [script, n] of counts) if (n > most) { best = script; most = n; }
  return best;
}

const LATIN_SPECIAL: Record<string, string> = {
  ß: 'ss', æ: 'ae', Æ: 'ae', ø: 'o', Ø: 'o', ł: 'l', Ł: 'l', đ: 'd', Đ: 'd', þ: 'th', Þ: 'th', ı: 'i', œ: 'oe', Œ: 'oe', ð: 'd', Ð: 'd', ħ: 'h', Ħ: 'h',
  ŋ: 'ng', ſ: 's', ĸ: 'k', ŀ: 'l',
};

/** Latin text as plain lower-case ASCII letters, digits and spaces. */
export function foldLatin(text: string): string {
  return [...text.normalize('NFKD')].map((ch) => LATIN_SPECIAL[ch] ?? ch).join('')
    .replace(/[̀-ͯ]/g, '').toLowerCase();
}

const CYRILLIC: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'iu', я: 'ia',
  є: 'ie', і: 'i', ї: 'i', ґ: 'g', ў: 'u', ђ: 'dj', ј: 'j', љ: 'lj', њ: 'nj', ћ: 'c', џ: 'dz', ѓ: 'gj', ќ: 'kj', ѕ: 'dz',
};

const GREEK: Record<string, string> = {
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r',
  σ: 's', ς: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
};

const ARABIC: Record<string, string> = {
  ا: 'a', أ: 'a', إ: 'i', آ: 'a', ٱ: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h', خ: 'kh', د: 'd', ذ: 'dh', ر: 'r', ز: 'z', س: 's', ش: 'sh',
  ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: '', غ: 'gh', ف: 'f', ق: 'q', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'u', ي: 'i', ة: 'a', ى: 'a',
  ء: '', ئ: '', ؤ: 'u', پ: 'p', چ: 'ch', ژ: 'zh', گ: 'g', ک: 'k', ی: 'i', ٹ: 't', ڈ: 'd', ڑ: 'r', ں: 'n', ھ: 'h', ے: 'e', ۃ: 'a',
};

const HEBREW: Record<string, string> = {
  א: '', ב: 'b', ג: 'g', ד: 'd', ה: 'h', ו: 'v', ז: 'z', ח: 'kh', ט: 't', י: 'y', כ: 'k', ך: 'kh', ל: 'l', מ: 'm', ם: 'm', נ: 'n', ן: 'n',
  ס: 's', ע: '', פ: 'p', ף: 'f', צ: 'ts', ץ: 'ts', ק: 'k', ר: 'r', ש: 'sh', ת: 't',
};

const ARMENIAN: Record<string, string> = {
  ա: 'a', բ: 'b', գ: 'g', դ: 'd', ե: 'e', զ: 'z', է: 'e', ը: 'y', թ: 't', ժ: 'zh', ի: 'i', լ: 'l', խ: 'kh', ծ: 'ts', կ: 'k', հ: 'h', ձ: 'dz',
  ղ: 'gh', ճ: 'ch', մ: 'm', յ: 'y', ն: 'n', շ: 'sh', ո: 'o', չ: 'ch', պ: 'p', ջ: 'j', ռ: 'r', ս: 's', վ: 'v', տ: 't', ր: 'r', ց: 'ts', ւ: 'v',
  փ: 'p', ք: 'k', օ: 'o', ֆ: 'f', և: 'ev',
};

const GEORGIAN: Record<string, string> = {
  ა: 'a', ბ: 'b', გ: 'g', დ: 'd', ე: 'e', ვ: 'v', ზ: 'z', თ: 't', ი: 'i', კ: 'k', ლ: 'l', მ: 'm', ნ: 'n', ო: 'o', პ: 'p', ჟ: 'zh', რ: 'r',
  ს: 's', ტ: 't', უ: 'u', ფ: 'p', ქ: 'k', ღ: 'gh', ყ: 'q', შ: 'sh', ჩ: 'ch', ც: 'ts', ძ: 'dz', წ: 'ts', ჭ: 'ch', ხ: 'kh', ჯ: 'j', ჰ: 'h',
};

// Hangul jamo, Revised Romanization: initials, medials, finals.
const HANGUL_INITIAL = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const HANGUL_MEDIAL = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const HANGUL_FINAL = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l', 'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];

function hangul(ch: string): string | undefined {
  const code = ch.codePointAt(0)!;
  if (code < 0xac00 || code > 0xd7a3) return undefined;
  const index = code - 0xac00;
  return HANGUL_INITIAL[Math.floor(index / 588)]! + HANGUL_MEDIAL[Math.floor((index % 588) / 28)]! + HANGUL_FINAL[index % 28]!;
}

// Kana by Hepburn: the base syllables (hiragana; katakana is shifted to it), then the small ya,
// yu and yo after an i-syllable, the small tsu doubling the next consonant, ー lengthening.
const KANA: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o', か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko', さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to', な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no', は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo', や: 'ya', ゆ: 'yu', よ: 'yo', ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro', わ: 'wa', を: 'o', ん: 'n',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go', ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo', だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo', ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po', ゔ: 'vu',
};
const SMALL_Y: Record<string, string> = { ゃ: 'a', ゅ: 'u', ょ: 'o' };

function kana(text: string): string {
  const hira = [...text].map((ch) => {
    const code = ch.codePointAt(0)!;
    return code >= 0x30a1 && code <= 0x30f6 ? String.fromCodePoint(code - 0x60) : ch;
  });
  let out = '';
  let double = false;
  for (let i = 0; i < hira.length; i++) {
    const ch = hira[i]!;
    if (ch === 'っ') { double = true; continue; }
    if (ch === 'ー') { out += out.at(-1) ?? ''; continue; }
    const small = SMALL_Y[ch];
    if (small !== undefined) {
      // ki + ya: kya; shi + ya: sha; chi + ya: cha; ji + ya: ja.
      out = /(sh|ch|j)i$/.test(out) ? `${out.slice(0, -1)}${small}` : `${out.slice(0, -1)}y${small}`;
      continue;
    }
    const syllable = KANA[ch];
    if (syllable === undefined) { out += ch; continue; }
    out += double ? (syllable.startsWith('ch') ? `t${syllable}` : `${syllable[0]}${syllable}`) : syllable;
    double = false;
  }
  return out;
}

const HARAKAT = /[ً-ٰٟۖ-ۭ֑-ׇ]/g;

/** A name's text in Latin letters (see the header): lower-case, accents dropped, other scripts transliterated. */
export function toLatin(text: string): string {
  const script = scriptOf(text);
  const lower = text.normalize('NFC').toLowerCase().replace(HARAKAT, '');
  let out: string;
  switch (script) {
    case 'cyrillic': {
      const ukrainian = /[іїєґ]/.test(lower);
      out = [...lower].map((ch) => (ukrainian && ch === 'г' ? 'h' : ukrainian && ch === 'и' ? 'y' : CYRILLIC[ch] ?? ch)).join('');
      break;
    }
    case 'greek': {
      const plain = lower.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ου/g, 'ou');
      out = [...plain].map((ch) => GREEK[ch] ?? ch).join('');
      break;
    }
    case 'arabic': out = [...lower].map((ch) => ARABIC[ch] ?? ch).join(''); break;
    case 'hebrew': out = [...lower].map((ch) => HEBREW[ch] ?? ch).join(''); break;
    case 'armenian': out = [...lower].map((ch) => ARMENIAN[ch] ?? ch).join(''); break;
    case 'georgian': out = [...lower].map((ch) => GEORGIAN[ch] ?? ch).join(''); break;
    // A Korean name is written without spaces: each syllable apart, so the family name (usually the first) stands alone.
    case 'hangul': out = [...lower].map((ch) => { const r = hangul(ch); return r === undefined ? ch : ` ${r} `; }).join('').replace(/\s+/g, ' ').trim(); break;
    case 'kana': out = kana(lower); break;
    default: out = lower;
  }
  return foldLatin(out);
}

const DIGRAPHS: [RegExp, string][] = [[/sch/g, 'S'], [/sh/g, 'S'], [/ch/g, 'C'], [/kh/g, 'H'], [/gh/g, 'G'], [/th/g, 'T'], [/dh/g, 'D'], [/zh/g, 'Z'], [/ph/g, 'f'], [/ck/g, 'k'], [/q/g, 'k']];

/** The consonant skeleton of one Latin word (see the header): mhmd for Mohammed, Muhammad and محمد. */
export function skeleton(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (w === '') return '';
  for (const [re, to] of DIGRAPHS) w = w.replace(re, to);
  const first = w[0]!;
  const rest = w.slice(1).replace(/[aeiouyw]/g, '');
  const joined = (/[aeiouyw]/.test(first) ? '' : first) + rest;
  return joined.replace(/(.)\1+/g, '$1').toLowerCase();
}
