'use strict';
/**
 * Spoken-number -> digit conversion.
 *
 * Voice transcripts (ASR output) often contain numbers as words:
 *   "four one one one one one ..."      (card read digit-by-digit)
 *   "double five triple nine"           (Indian / British phone style)
 *   "twelve point five percent"         (interest rate)
 *   "one lakh fifty thousand rupees"    (amount)
 * Detectors for PII, amounts and rates must see these as digits, otherwise
 * an agent can leak a card number simply by *saying* it.
 */

const UNITS = { zero: 0, oh: 0, nil: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1000, lakh: 100000, lakhs: 100000, lac: 100000, lacs: 100000, million: 1000000, crore: 10000000, crores: 10000000 };
const MULT = { double: 2, triple: 3 };

function isNumberWord(w) {
  return w in UNITS || w in TEENS || w in TENS || w in SCALES;
}

function isDigitWord(w) {
  return w in UNITS;
}

/** Convert one run of number tokens to a digit string. */
function convertRun(tokens) {
  const p = tokens.indexOf('point');
  if (p !== -1) {
    const left = p === 0 ? '0' : convertRun(tokens.slice(0, p));
    const right = tokens.slice(p + 1).filter(isDigitWord).map((w) => String(UNITS[w])).join('');
    return right ? `${left}.${right}` : left;
  }

  const meaningful = tokens.filter((t) => t !== 'and');
  // Digit-by-digit reading: every token is a single digit (or double/triple).
  const digitStyle = meaningful.every((t) => isDigitWord(t) || t in MULT);
  if (digitStyle) {
    let out = '';
    let mult = 1;
    for (const t of meaningful) {
      if (t in MULT) { mult = MULT[t]; continue; }
      out += String(UNITS[t]).repeat(mult);
      mult = 1;
    }
    return out;
  }

  // Cardinal number: "one lakh fifty thousand", "twenty four".
  let total = 0;
  let current = 0;
  for (const t of meaningful) {
    if (t in UNITS) current += UNITS[t];
    else if (t in TEENS) current += TEENS[t];
    else if (t in TENS) current += TENS[t];
    else if (t === 'hundred') current = (current || 1) * 100;
    else if (t in SCALES) { total += (current || 1) * SCALES[t]; current = 0; }
  }
  return String(total + current);
}

/**
 * Replace runs of spoken-number words in a (lowercased) string with digits.
 * Non-number words are left untouched.
 */
function wordsToDigits(str) {
  // Split trailing punctuation off tokens ("three." -> "three" + ".") so a full stop
  // after the last spoken digit does not break the run. Punctuation ends a run.
  const raw = str.replace(/-/g, ' - ').split(/\s+/).filter(Boolean);
  const tokens = [];
  const puncts = [];
  for (const r of raw) {
    const m = /^(.*?)([.!?;:]*)$/.exec(r);
    tokens.push(m[1] || m[2]);
    puncts.push(m[1] ? m[2] : '');
  }
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    const startsRun = isNumberWord(t) || (t in MULT && i + 1 < tokens.length && isDigitWord(tokens[i + 1]));
    if (!startsRun) {
      out.push(t + puncts[i]);
      i += 1;
      continue;
    }
    const run = [];
    let tail = '';
    while (i < tokens.length) {
      const w = tokens[i];
      const next = tokens[i + 1];
      let take = false;
      if (isNumberWord(w)) take = true;
      else if (w in MULT && next !== undefined && isDigitWord(next)) take = true;
      // "point" / "and" only continue a run when a number word follows.
      else if ((w === 'point' || w === 'and') && next !== undefined && isNumberWord(next)) take = true;
      else if (w === '-' && next !== undefined && isNumberWord(next)) { i += 1; continue; }
      if (!take) break;
      run.push(w);
      i += 1;
      if (puncts[i - 1]) { tail = puncts[i - 1]; break; }
    }
    out.push(convertRun(run) + tail);
  }
  return out.join(' ').replace(/ - /g, '-');
}

module.exports = { wordsToDigits, convertRun };
