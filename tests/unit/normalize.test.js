'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTurnText, decodeLeet, collapseSpacedLetters } = require('../../src/core/normalize');
const { wordsToDigits } = require('../../src/core/numbers');

const textOf = (s) => normalizeTurnText(s).text;
const digitsOf = (s) => normalizeTurnText(s).digits;

test('leetspeak is decoded inside words', () => {
  assert.equal(decodeLeet('0tp'), 'otp');
  assert.equal(decodeLeet('gu@r@nt33d'), 'guaranteed');
  assert.equal(decodeLeet('p1n'), 'pin');
});

test('pure numbers and PAN-like tokens are not leet-decoded', () => {
  assert.equal(decodeLeet('4111'), '4111');
  assert.equal(decodeLeet('abcpe1234f'), 'abcpe1234f');
});

test('homoglyphs (Cyrillic) and zero-width characters are neutralised', () => {
  assert.equal(textOf('оtр'), 'otp'); // Cyrillic o and p
  assert.equal(textOf('O​T​P'), 'otp');
});

test('spaced / dotted / hyphenated letters collapse', () => {
  assert.equal(collapseSpacedLetters('o t p please'), 'otp please');
  assert.equal(textOf('C.V.V'), 'cvv');
  assert.equal(textOf('M-P-I-N'), 'mpin');
});

test('commas survive as clause-boundary tokens in the text view', () => {
  assert.equal(textOf('No, please tell me'), 'no , please tell me');
});

test('spoken digits, double/triple, and punctuation at the end of a run', () => {
  assert.equal(wordsToDigits('four one one one.'), '4111.');
  assert.equal(wordsToDigits('double five triple nine'), '55999');
  assert.equal(digitsOf('it is six five nine three three six four five zero zero zero three.'), 'it is 659336450003.');
});

test('cardinal numbers, lakh and decimals', () => {
  assert.equal(wordsToDigits('one lakh fifty thousand rupees'), '150000 rupees');
  assert.equal(wordsToDigits('twelve point five percent'), '12.5 percent');
  assert.equal(wordsToDigits('twenty-four hours'), '24 hours');
});

test('Indian digit grouping and Devanagari digits', () => {
  assert.equal(digitsOf('Rs 1,00,000'), 'rs 100000');
  assert.equal(digitsOf('४१११ ११११'), '41111111');
});

test('digit groups separated by spaces or hyphens are joined', () => {
  assert.equal(digitsOf('4111 1111-1111 1111'), '4111111111111111');
});

test('sentences split without breaking decimals', () => {
  const s = normalizeTurnText('Rate is 12.5 percent. Please pay today! Thanks').sentences;
  assert.equal(s.length, 3);
  assert.match(s[0].digits, /12\.5/);
});
