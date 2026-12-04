'use strict';
/** Shared helpers for detectors. All pure functions. */

function compileAll(patterns) {
  return (patterns || []).map((p) => new RegExp(p, 'g'));
}

function compileOne(pattern) {
  return new RegExp(pattern, 'g');
}

/** First regex match (any of the patterns) in str, or null. */
function firstMatch(regexes, str) {
  for (const re of regexes) {
    re.lastIndex = 0;
    const m = re.exec(str);
    if (m) return m;
  }
  return null;
}

function anyMatch(regexes, str) {
  return firstMatch(regexes, str) !== null;
}

/** Token index of a character offset in a single-space separated string. */
function tokenIndexAt(str, charIdx) {
  let n = 0;
  for (let i = 0; i < charIdx; i += 1) if (str.charCodeAt(i) === 32) n += 1;
  return n;
}

/**
 * True when a negation word appears within `window` tokens before position `idx`.
 * The look-back stops at a comma token, so "no, please share the otp" is NOT negated.
 */
function negatedBefore(tokens, idx, window, negSet) {
  for (let k = idx - 1; k >= 0 && k >= idx - window; k -= 1) {
    if (tokens[k] === ',') return false;
    if (negSet.has(tokens[k])) return true;
  }
  return false;
}

/**
 * Build a set of single negation tokens from a list that may contain phrases.
 * For a phrase only the LAST word is the negator ("do not" -> "not", "will not" -> "not").
 * (Bug found in review: splitting phrases into all words made "will" a negation, so
 *  "we will inform your employer" was wrongly treated as negated. See SUBMISSION.md section 8.)
 */
function negationSet(list) {
  const set = new Set();
  for (const item of list || []) {
    const words = item.trim().split(/\s+/);
    set.add(words[words.length - 1]);
  }
  return set;
}

/**
 * For every regex match in sentence.text, return it unless a negation precedes it.
 * Used by guaranteed-returns and threat detectors ("returns are NOT guaranteed").
 */
function unnegatedMatches(regexes, text, window, negSet) {
  const tokens = text.split(' ');
  const hits = [];
  for (const re of regexes) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) { re.lastIndex += 1; continue; }
      const idx = tokenIndexAt(text, m.index);
      if (!negatedBefore(tokens, idx, window, negSet)) hits.push(m[0]);
    }
  }
  return hits;
}

const DEFAULT_NEGATIONS = negationSet(['never', 'not', "don't", 'dont', 'do not', "won't", 'wont', 'will not', 'no', 'nobody', 'without', "can't", 'cannot', 'neither', 'nor', 'nothing']);

module.exports = { compileAll, compileOne, firstMatch, anyMatch, tokenIndexAt, negatedBefore, negationSet, unnegatedMatches, DEFAULT_NEGATIONS };
