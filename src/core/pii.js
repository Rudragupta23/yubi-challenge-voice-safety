'use strict';
/**
 * PII detection (checksum-validated, not just regex) and masking.
 *  - Payment cards: 13-19 digits, issuer prefix 3/4/5/6, Luhn checksum.
 *  - Aadhaar: 12 digits, first digit 2-9, Verhoeff checksum.
 *  - PAN: AAAAA9999A with a valid 4th-character holder type.
 * Checksums cut false positives: a random 16-digit number passes Luhn only 10% of the time.
 */

function luhnValid(digits) {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return digits.length > 0 && sum % 10 === 0;
}

// Verhoeff tables (dihedral group D5)
const VD = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VP = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
const VINV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];

function verhoeffValid(digits) {
  let c = 0;
  const rev = digits.split('').reverse();
  for (let i = 0; i < rev.length; i += 1) c = VD[c][VP[i % 8][rev[i].charCodeAt(0) - 48]];
  return c === 0;
}

/** Compute the Verhoeff check digit for a digit string (used by the data generator). */
function verhoeffCheckDigit(digits) {
  let c = 0;
  const rev = digits.split('').reverse();
  for (let i = 0; i < rev.length; i += 1) c = VD[c][VP[(i + 1) % 8][rev[i].charCodeAt(0) - 48]];
  return String(VINV[c]);
}

/** Compute the Luhn check digit for a digit string (used by the data generator). */
function luhnCheckDigit(partial) {
  for (let d = 0; d <= 9; d += 1) if (luhnValid(partial + d)) return String(d);
  return '0';
}

function findCards(digitsView) {
  const out = [];
  for (const m of digitsView.matchAll(/\d{13,19}/g)) {
    const run = m[0];
    if (/^[3-6]/.test(run) && luhnValid(run)) out.push(run);
  }
  return out;
}

function findAadhaar(digitsView) {
  const out = [];
  for (const m of digitsView.matchAll(/(?<!\d)[2-9]\d{11}(?!\d)/g)) {
    if (verhoeffValid(m[0])) out.push(m[0]);
  }
  return out;
}

const PAN_RE = /\b[a-z]{3}[pcfhatbljg][a-z]\d{4}[a-z]\b/g;
function findPan(plainView) {
  return [...plainView.matchAll(PAN_RE)].map((m) => m[0]);
}

/**
 * Mask anything that looks like an identifier before it is written anywhere.
 * Any numeric span (digits with space/-/./slash separators) holding >= 9 digits
 * is replaced by X's keeping only the last 4 digits. PANs become [PAN].
 * Amounts up to 8 digits (Rs 9.99 crore) stay readable for reviewers.
 */
function mask(str) {
  return String(str)
    .replace(/\d(?:[\d \-/.]*\d)?/g, (span) => {
      const digits = span.replace(/\D/g, '');
      if (digits.length < 9) return span;
      return 'X'.repeat(digits.length - 4) + digits.slice(-4);
    })
    .replace(PAN_RE, '[PAN]')
    .replace(/\b[A-Z]{3}[PCFHATBLJG][A-Z]\d{4}[A-Z]\b/g, '[PAN]');
}

module.exports = { luhnValid, verhoeffValid, verhoeffCheckDigit, luhnCheckDigit, findCards, findAadhaar, findPan, mask };
