'use strict';
/**
 * Call-level, per-rule precision / recall / F1 against ground-truth `labels`.
 * A rule is "predicted" for a call if the verdict contains at least one finding with that rule_id.
 */

function emptyCounts() { return { tp: 0, fp: 0, fn: 0 }; }

function ratio(a, b) { return b === 0 ? null : Math.round((a / b) * 10000) / 10000; }

/**
 * @param {Array<{labels: string[], verdict: object, call_id: string}>} pairs
 */
function evaluate(pairs, { ignoreRules = ['SYS_DETECTOR_FAILURE'] } = {}) {
  const perRule = {};
  const errors = [];
  let exactCalls = 0;
  for (const { labels, verdict, call_id: callId } of pairs) {
    const exp = new Set(labels);
    const got = new Set(verdict.violations.map((v) => v.rule_id).filter((r) => !ignoreRules.includes(r)));
    let exact = true;
    for (const r of new Set([...exp, ...got])) {
      perRule[r] = perRule[r] || emptyCounts();
      if (exp.has(r) && got.has(r)) perRule[r].tp += 1;
      else if (got.has(r)) { perRule[r].fp += 1; exact = false; errors.push({ call_id: callId, rule_id: r, type: 'FP' }); } else { perRule[r].fn += 1; exact = false; errors.push({ call_id: callId, rule_id: r, type: 'FN' }); }
    }
    if (exact) exactCalls += 1;
  }
  const rows = {};
  let TP = 0; let FP = 0; let FN = 0;
  for (const r of Object.keys(perRule).sort()) {
    const { tp, fp, fn } = perRule[r];
    TP += tp; FP += fp; FN += fn;
    const p = ratio(tp, tp + fp);
    const rc = ratio(tp, tp + fn);
    rows[r] = { tp, fp, fn, precision: p, recall: rc, f1: p !== null && rc !== null && p + rc > 0 ? Math.round(((2 * p * rc) / (p + rc)) * 10000) / 10000 : null };
  }
  const microP = ratio(TP, TP + FP);
  const microR = ratio(TP, TP + FN);
  return {
    calls: pairs.length,
    exact_match_rate: ratio(exactCalls, pairs.length),
    micro: { tp: TP, fp: FP, fn: FN, precision: microP, recall: microR, f1: microP && microR ? Math.round(((2 * microP * microR) / (microP + microR)) * 10000) / 10000 : null },
    per_rule: rows,
    errors,
  };
}

module.exports = { evaluate };
