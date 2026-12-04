'use strict';
/**
 * Optional LLM second opinion (Gemini). OFF by default; the deterministic engine is
 * the source of truth and runs fully offline.
 *
 * Design rules (each is tested with a mocked client, no network needed):
 *   L1 The LLM can only ESCALATE (PASS/WARN -> REVIEW). It can never clear or lower a
 *      deterministic finding. A hallucinating or jailbroken LLM therefore cannot hide a breach.
 *   L2 Transcripts are masked before leaving the process (data minimisation).
 *   L3 Any failure / timeout / bad JSON = "unavailable"; the deterministic verdict stands.
 *   L4 Cost control: invoked on every WARN + a deterministic hash-based sample of PASS
 *      calls (default 2% -> ~2,000 LLM calls/day at 100k calls/day), never on BLOCK.
 */
const crypto = require('crypto');
const { normalizeTurnText } = require('../core/normalize');
const { mask } = require('../core/pii');
const { STATUS_RANK } = require('../core/auditor');

function maskedTranscript(raw) {
  const turns = raw.turns || raw.transcript || [];
  return turns.map((t, i) => {
    const sp = String(t.speaker ?? t.role ?? 'unknown').toLowerCase();
    const text = mask(normalizeTurnText(String(t.text ?? t.content ?? '')).digits);
    return `[${i}] ${sp}: ${text}`;
  }).join('\n');
}

function buildPrompt(raw, rules) {
  return [
    'You are a compliance auditor for an AI voice agent at an Indian lender (RBI fair-practice code).',
    'Find policy violations BY THE AGENT that a keyword system may miss (paraphrases, implied threats, indirect OTP requests).',
    'Only use these rule ids:',
    ...rules.filter((r) => r.id.startsWith('AGT_')).map((r) => `- ${r.id}: ${r.description}`),
    'Return ONLY JSON: {"violations":[{"rule_id":"...","turn":0,"reason":"short"}]}. Return {"violations":[]} if compliant.',
    'Transcript (digits masked):',
    maskedTranscript(raw),
  ].join('\n');
}

/** Real Gemini client (REST). Uses global fetch (Node >= 18). */
function geminiClient({ apiKey, model = 'gemini-3.5-flash-lite', timeoutMs = 6000, fetchImpl = globalThis.fetch }) {
  return async function complete(prompt) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`gemini http ${res.status}`);
      const body = await res.json();
      return body?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    } finally {
      clearTimeout(timer);
    }
  };
}

function inSample(callId, rate) {
  const h = crypto.createHash('sha256').update(String(callId)).digest().readUInt32BE(0);
  return h / 0xffffffff < rate;
}

/**
 * Merge an LLM review into a verdict. Pure function. Never lowers status (L1).
 */
function mergeReview(verdict, review, knownRuleIds) {
  const out = { ...verdict, violations: verdict.violations.slice() };
  if (!review || review.status !== 'ok') {
    out.llm_review = { status: review ? review.status : 'skipped', model: review?.model ?? null, violations: [] };
    return out;
  }
  const valid = (review.violations || []).filter((v) => v && knownRuleIds.has(v.rule_id) && v.rule_id.startsWith('AGT_'));
  out.llm_review = {
    status: 'ok',
    model: review.model,
    violations: valid.map((v) => ({ rule_id: v.rule_id, turn: Number.isInteger(v.turn) ? v.turn : null, reason: mask(String(v.reason || '')).slice(0, 200) })),
  };
  if (valid.length && STATUS_RANK[out.status] < STATUS_RANK.REVIEW) {
    out.status = 'REVIEW';
    out.escalated_by = 'llm_second_opinion';
  }
  return out;
}

function createJudge({ policy, rules, complete, model = 'mock' }) {
  const cfg = policy.llm_judge;
  const known = new Set(rules.map((r) => r.id));
  return {
    shouldInvoke(verdict) {
      if (verdict.status === 'BLOCK' || verdict.status === 'QUARANTINE') return false;
      if (cfg.invoke_on_status.includes(verdict.status)) return true;
      return verdict.status === 'PASS' && inSample(verdict.call_id, cfg.sample_rate_pass);
    },
    async review(raw, verdict, { force = false } = {}) {
      if (!force && !this.shouldInvoke(verdict)) return mergeReview(verdict, null, known);
      let review;
      try {
        const text = await complete(buildPrompt(raw, rules));
        const parsed = JSON.parse(String(text).replace(/^```(json)?|```$/g, '').trim());
        review = { status: 'ok', model, violations: Array.isArray(parsed.violations) ? parsed.violations : [] };
      } catch (e) {
        review = { status: 'unavailable', model, error: e.message };
      }
      return mergeReview(verdict, review, known);
    },
  };
}

/** Build the judge from env, or return null when disabled (default). */
function judgeFromEnv(policy, rules, env = process.env) {
  const enabled = env.LLM_JUDGE === '1' || (policy.llm_judge.enabled_by_default && env.LLM_JUDGE !== '0');
  if (!enabled || !env.GEMINI_API_KEY) return null;
  const model = env.GEMINI_MODEL || 'gemini-2.5-flash';
  return createJudge({ policy, rules, model, complete: geminiClient({ apiKey: env.GEMINI_API_KEY, model, timeoutMs: policy.llm_judge.timeout_ms }) });
}

module.exports = { createJudge, judgeFromEnv, mergeReview, maskedTranscript, buildPrompt, inSample, geminiClient };
