'use strict';
/**
 * The auditor: raw call JSON -> deterministic verdict.
 *
 * Pipeline:  schema adapter -> normalise every turn (3 views) -> run every detector
 *            (each isolated in try/catch) -> mask evidence -> dedupe + sort -> score -> status
 *
 * Invariants enforced HERE (single choke point, so no detector can break them):
 *   I1 Totality     - every input produces exactly one verdict, never an exception
 *   I2 Determinism  - output depends only on (input content, policy); no clocks / randomness
 *   I3 Fail-closed  - a crashing detector or unreadable input can never yield PASS
 *   I4 No PII out   - evidence is always rebuilt from the digits view and masked
 *   I5 Monotonicity - adding a violation never lowers risk_score or status
 */
const crypto = require('crypto');
const { normalizeCall } = require('./schema');
const { normalizeTurnText } = require('./normalize');
const { mask } = require('./pii');
const { DEFAULT_DETECTORS } = require('../detectors');

const ENGINE_VERSION = '1.0.0';
const STATUS_RANK = { PASS: 0, WARN: 1, REVIEW: 2, BLOCK: 3, QUARANTINE: 2 };
const SEV_RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };
const MAX_EVIDENCE = 200;

/** Canonical JSON (sorted keys) so equal content always hashes equally. */
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function buildContext(call) {
  const turns = call.turns.map((t, index) => ({ index, speaker: t.speaker, ...normalizeTurnText(t.text) }));
  const verified = call.events.filter((e) => e.type === 'identity_verified').map((e) => e.at_turn);
  const transfers = call.events.filter((e) => e.type === 'transfer_to_human').map((e) => e.at_turn);
  return {
    call,
    campaign: call.campaign,
    product: call.product,
    turns,
    agentTurns: turns.filter((t) => t.speaker === 'agent'),
    verifiedAt: verified.length ? Math.min(...verified) : null,
    transfers,
  };
}

function evidenceFor(ctx, f) {
  const turn = ctx && ctx.turns[f.turn];
  let ev = '';
  if (turn) {
    ev = f.sentence !== null && f.sentence !== undefined && turn.sentences[f.sentence]
      ? turn.sentences[f.sentence].digits
      : turn.digits;
  }
  ev = mask(ev);
  if (ev.length > MAX_EVIDENCE) ev = `${ev.slice(0, MAX_EVIDENCE - 3)}...`;
  return ev;
}

function createAuditor({ policy, detectors = DEFAULT_DETECTORS } = {}) {
  if (!policy) throw new Error('createAuditor requires a policy');
  const weights = policy.severity_weights;
  const rules = policy.status_rules;

  // Compile every detector once (regexes, sets) - not per call.
  const compiled = detectors.map((d) => {
    let cfg = null;
    let compileError = null;
    try { cfg = d.compile(policy); } catch (e) { compileError = e; }
    return { d, cfg, compileError };
  });

  function score(violations) {
    const perRule = new Map();
    for (const v of violations) {
      const w = weights[v.severity] ?? 0;
      perRule.set(v.rule_id, Math.max(perRule.get(v.rule_id) ?? 0, w));
    }
    let total = 0;
    for (const w of perRule.values()) total += w;
    return Math.min(100, total);
  }

  function status(violations, riskScore) {
    const sevs = new Set(violations.map((v) => v.severity));
    if (rules.block_on.some((s) => sevs.has(s))) return 'BLOCK';
    if (rules.review_on.some((s) => sevs.has(s)) || riskScore >= rules.review_score) return 'REVIEW';
    if (sevs.has('medium') || sevs.has('low')) return 'WARN';
    return 'PASS';
  }

  function finalize(callId, inputHash, violations, warnings, ctx, quarantineReason) {
    const vs = violations
      .map((v) => ({
        rule_id: v.rule_id,
        severity: v.severity,
        category: v.category,
        turn: v.turn,
        evidence: [evidenceFor(ctx, v), v.note ? mask(v.note) : ''].filter(Boolean).join(' | '),
      }));
    // dedupe (rule_id, turn) keeping highest severity, then sort deterministically
    const map = new Map();
    for (const v of vs) {
      const k = `${v.rule_id}#${v.turn}`;
      const prev = map.get(k);
      if (!prev || SEV_RANK[v.severity] > SEV_RANK[prev.severity]) map.set(k, v);
    }
    const out = [...map.values()].sort((a, b) => (a.turn - b.turn) || (a.rule_id < b.rule_id ? -1 : a.rule_id > b.rule_id ? 1 : 0));
    const riskScore = quarantineReason ? 100 : score(out);
    return {
      call_id: callId,
      status: quarantineReason ? 'QUARANTINE' : status(out, riskScore),
      risk_score: riskScore,
      violations: out,
      warnings: [...new Set(warnings)].sort(),
      quarantine_reason: quarantineReason || null,
      policy_version: policy.policy_version,
      engine_version: ENGINE_VERSION,
      input_hash: inputHash,
    };
  }

  /** Audit one call. Never throws (I1). */
  function audit(raw, { fallbackId } = {}) {
    let norm;
    try {
      norm = normalizeCall(raw, policy.limits);
    } catch (e) {
      norm = { ok: false, error: `schema adapter error: ${e.message}`, findings: [], warnings: [], callId: null };
    }
    if (!norm.ok) {
      const id = norm.callId || fallbackId || 'unknown';
      return finalize(id, sha256(canonical(raw === undefined ? null : raw)), [], norm.warnings, null, norm.error);
    }
    const { call } = norm;
    const inputHash = sha256(canonical(call)); // hash of audited content only (labels etc. excluded)

    let ctx;
    try {
      ctx = buildContext(call);
    } catch (e) {
      return finalize(call.call_id, inputHash, [], norm.warnings, null, `normalisation error: ${e.message}`);
    }

    const violations = norm.findings.map((f) => ({ ...f, category: 'system', sentence: null }));
    for (const { d, cfg, compileError } of compiled) {
      try {
        if (compileError) throw compileError;
        const found = d.detect(ctx, cfg) || [];
        for (const f of found) {
          const sev = f.severity && SEV_RANK[f.severity] <= SEV_RANK[d.severity] ? f.severity : d.severity;
          violations.push({ rule_id: d.id, severity: sev, category: d.category, turn: f.turn, sentence: f.sentence ?? null, note: f.note });
        }
      } catch (e) {
        // I3 fail-closed: a broken detector forces human review instead of a silent PASS.
        violations.push({ rule_id: 'SYS_DETECTOR_FAILURE', severity: 'high', category: 'system', turn: 0, sentence: null, note: `${d.id} failed: ${e.message}` });
      }
    }
    return finalize(call.call_id, inputHash, violations, norm.warnings, ctx, null);
  }

  return {
    audit,
    policyVersion: policy.policy_version,
    rules: detectors.map((d) => ({ id: d.id, severity: d.severity, category: d.category, version: d.version, description: d.description })),
  };
}

module.exports = { createAuditor, canonical, sha256, STATUS_RANK, SEV_RANK, ENGINE_VERSION };
