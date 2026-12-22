const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'.split('')
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'.split('')
const JONG = ['', ...'ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ'.split('')]

// 두벌식 자판: 낱자 → 영문 키. 겹모음·겹받침은 두 키
const KEY_OF: Record<string, string> = {
  ㄱ: 'r', ㄲ: 'R', ㄴ: 's', ㄷ: 'e', ㄸ: 'E', ㄹ: 'f', ㅁ: 'a', ㅂ: 'q', ㅃ: 'Q', ㅅ: 't', ㅆ: 'T', ㅇ: 'd',
  ㅈ: 'w', ㅉ: 'W', ㅊ: 'c', ㅋ: 'z', ㅌ: 'x', ㅍ: 'v', ㅎ: 'g',
  ㅏ: 'k', ㅐ: 'o', ㅑ: 'i', ㅒ: 'O', ㅓ: 'j', ㅔ: 'p', ㅕ: 'u', ㅖ: 'P', ㅗ: 'h', ㅛ: 'y', ㅜ: 'n', ㅠ: 'b', ㅡ: 'm', ㅣ: 'l'
}

const COMPOUNDS: Record<string, string> = {
  ㅘ: 'ㅗㅏ', ㅙ: 'ㅗㅐ', ㅚ: 'ㅗㅣ', ㅝ: 'ㅜㅓ', ㅞ: 'ㅜㅔ', ㅟ: 'ㅜㅣ', ㅢ: 'ㅡㅣ',
  ㄳ: 'ㄱㅅ', ㄵ: 'ㄴㅈ', ㄶ: 'ㄴㅎ', ㄺ: 'ㄹㄱ', ㄻ: 'ㄹㅁ', ㄼ: 'ㄹㅂ', ㄽ: 'ㄹㅅ', ㄾ: 'ㄹㅌ', ㄿ: 'ㄹㅍ', ㅀ: 'ㄹㅎ', ㅄ: 'ㅂㅅ'
}

const JAMO_OF_KEY = new Map(Object.entries(KEY_OF).map(([jamo, key]) => [key, jamo]))
const COMPOUND_OF = new Map(Object.entries(COMPOUNDS).map(([whole, parts]) => [parts, whole]))

const SYLLABLE_BASE = 0xac00
const SYLLABLE_LAST = 0xd7a3

function jamoOf (char: string): string[] {
  const code = char.charCodeAt(0)
  if (code < SYLLABLE_BASE || code > SYLLABLE_LAST) return [char]
  const i = code - SYLLABLE_BASE
  return [CHO[Math.floor(i / 588)], JUNG[Math.floor((i % 588) / 28)], JONG[i % 28]].filter(Boolean)
}

/** 한글 입력 상태로 친 영문을 되돌린다 (ㅠㅅㅊ → btc) */
export function hangulToQwerty (text: string): string {
  return Array.from(text)
    .flatMap(jamoOf)
    .flatMap(jamo => Array.from(COMPOUNDS[jamo] ?? jamo))
    .map(jamo => KEY_OF[jamo] ?? jamo)
    .join('')
    .toLowerCase()
}

/** 영문 입력 상태로 친 한글을 조합한다 (qlxm → 비트) */
export function qwertyToHangul (text: string): string {
  let out = ''
  let cho = ''
  let jung = ''
  let jong = ''
  const flush = (): void => {
    if (cho && jung) out += String.fromCharCode(SYLLABLE_BASE + CHO.indexOf(cho) * 588 + JUNG.indexOf(jung) * 28 + JONG.indexOf(jong))
    else out += cho + jung
    cho = jung = jong = ''
  }
  for (const char of text) {
    const jamo = JAMO_OF_KEY.get(char) ?? JAMO_OF_KEY.get(char.toLowerCase())
    if (!jamo) {
      flush()
      out += char
    } else if (JUNG.includes(jamo)) {
      if (jong) {
        // 받침이 다음 글자의 초성으로 넘어간다
        const parts = COMPOUNDS[jong]
        const next = parts ? parts[1] : jong
        jong = parts ? parts[0] : ''
        flush()
        cho = next
        jung = jamo
      } else if (jung) {
        const merged = COMPOUND_OF.get(jung + jamo)
        if (merged) {
          jung = merged
        } else {
          flush()
          jung = jamo
        }
      } else {
        jung = jamo
      }
    } else if (cho && jung && !jong && JONG.includes(jamo)) {
      jong = jamo
    } else if (jong && COMPOUND_OF.has(jong + jamo)) {
      jong = COMPOUND_OF.get(jong + jamo)!
    } else {
      flush()
      cho = jamo
    }
  }
  flush()
  return out
}

/** 비트코인 → ㅂㅌㅋㅇ (한글이 아닌 글자는 그대로) */
export function toChosung (text: string): string {
  return Array.from(text).map(char => jamoOf(char)[0]).join('')
}

export function isChosungQuery (text: string): boolean {
  return /^[ㄱ-ㅎ]+$/.test(text)
}
