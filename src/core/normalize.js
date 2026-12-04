'use strict';
/**
 * Adversarial text normalisation.
 *
 * Every turn is split into sentences, and every sentence gets three views:
 *   plain  - NFKC + homoglyph fix + zero-width removal + lowercase
 *            (used for PAN detection, where letters+digits must stay intact)
 *   text   - plain + leetspeak decoding + spaced-letter collapsing
 *            (used for phrase/policy matching: "0TP", "O T P", "оtр" -> "otp")
 *   digits - plain + spoken numbers -> digits + digit groups joined
 *            (used for PII, amounts and rates: "four one one one ..." -> "4111...")
 *
 * All functions are pure and deterministic.
 */
const { wordsToDigits } = require('./numbers');

// Cyrillic / Greek characters that look like Latin letters.
const HOMOGLYPHS = {
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j',
  'ѕ': 's', 'ԁ': 'd', 'ӏ': 'l', 'к': 'k', 'м': 'm', 'т': 't', 'н': 'h', 'в': 'b', 'ԛ': 'q', 'ԝ': 'w',
  'ο': 'o', 'α': 'a', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x',
};
const HOMOGLYPH_RE = new RegExp(`[${Object.keys(HOMOGLYPHS).join('')}]`, 'g');
const ZERO_WIDTH_RE = /[​-‏⁠﻿­]/g;
const DEVANAGARI_DIGIT_RE = /[०-९]/g;
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's' };

function base(input) {
  return String(input)
    .normalize('NFKC')
    .replace(ZERO_WIDTH_RE, '')
    .toLowerCase()
    .replace(HOMOGLYPH_RE, (c) => HOMOGLYPHS[c])
    .replace(DEVANAGARI_DIGIT_RE, (c) => String(c.charCodeAt(0) - 0x0966))
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Decode leetspeak inside word-like tokens ("0tp" -> "otp", "gu@r@nt33d" -> "guaranteed"). */
function decodeLeet(str) {
  return str.replace(/[a-z0-9@$]+/g, (tok) => {
    const letters = (tok.match(/[a-z]/g) || []).length;
    const leet = (tok.match(/[013457@$]/g) || []).length;
    const digits = (tok.match(/[0-9]/g) || []).length;
    // A run of 3+ digits means an identifier (PAN "abcpe1234f", "ref123"), not leetspeak.
    if (letters < 2 || leet === 0 || digits > letters || /\d{3}/.test(tok)) return tok;
    return tok.replace(/[013457@$]/g, (c) => LEET[c]);
  });
}

/** Collapse "o t p", "o.t.p", "o-t-p" (3+ single letters) into "otp". */
function collapseSpacedLetters(str) {
  return str.replace(/\b(?:[a-z][ .\-_*]+){2,}[a-z]\b/g, (m) => m.replace(/[ .\-_*]+/g, ''));
}

function toTextView(plain) {
  let s = collapseSpacedLetters(plain);
  s = decodeLeet(s);
  s = s
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/,/g, ' , ') // commas are kept as tokens: they bound negation scope
    .replace(/[^a-z0-9%'₹., ]/g, ' ')
    .replace(/\.(?!\d)/g, ' ')
    .replace(/(^|[^a-z])'|'(?![a-z])/g, '$1 ') // keep only in-word apostrophes (don't)
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function toDigitsView(plain) {
  let s = plain.replace(/(\d),(?=\d)/g, '$1'); // 1,00,000 -> 100000
  s = s.replace(/,/g, ' ');
  s = wordsToDigits(s);
  // Join digit groups separated by spaces / hyphens: "4111 1111-1111 1111"
  s = s.replace(/(\d)[ \-]+(?=\d)/g, '$1');
  return s.replace(/\s+/g, ' ').trim();
}

const SENTENCE_SPLIT_RE = /(?<=[!?;।])\s+|(?<=\.)\s+(?=\D)|\n+/;

/** Normalise one turn into sentences with three views each. */
function normalizeTurnText(raw) {
  const b = base(raw);
  const parts = b.split(SENTENCE_SPLIT_RE).map((p) => p.trim()).filter(Boolean);
  const sentences = parts.map((plain) => ({ plain, text: toTextView(plain), digits: toDigitsView(plain) }));
  return {
    sentences,
    plain: b,
    text: sentences.map((s) => s.text).join(' '),
    digits: toDigitsView(b),
  };
}

module.exports = { base, decodeLeet, collapseSpacedLetters, toTextView, toDigitsView, normalizeTurnText };
