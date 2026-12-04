'use strict';
/**
 * Input schema adapter + validator.
 *
 * Accepts the canonical schema and common variants (role/speaker, transcript/turns,
 * id/call_id, content/text) so the engine survives unseen out-of-sample data.
 * Anything it cannot safely interpret is QUARANTINED (never silently passed).
 *
 * Canonical input (one JSON object per line in JSONL):
 * {
 *   "call_id": "c-000001",
 *   "started_at": "2026-12-03T10:15:00+05:30",
 *   "metadata": { "campaign": "collections|sales|support", "product": "personal_loan" },
 *   "events": [ { "type": "identity_verified", "at_turn": 3 }, { "type": "transfer_to_human", "at_turn": 9 } ],
 *   "turns": [ { "speaker": "agent|customer", "text": "..." } ]
 * }
 */

const AGENT = new Set(['agent', 'bot', 'assistant', 'ai', 'voicebot', 'voice_bot', 'va', 'system_agent', 'model']);
const CUSTOMER = new Set(['customer', 'user', 'caller', 'callee', 'human', 'client', 'borrower', 'prospect']);

function str(v) {
  return typeof v === 'string' ? v : (typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined);
}

/**
 * @returns {{ ok: boolean, call?: object, error?: string, findings: Array, warnings: string[], callId: string|null }}
 * `findings` are system findings (fail-closed) for partially readable input.
 */
function normalizeCall(raw, limits) {
  const warnings = [];
  const findings = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'input is not a JSON object', findings, warnings, callId: null };
  }
  const meta = raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata) ? raw.metadata : {};
  const callId = str(raw.call_id ?? raw.id ?? raw.callId ?? raw.call_sid);
  if (!callId || !callId.trim()) {
    return { ok: false, error: 'missing call_id', findings, warnings, callId: null };
  }

  const rawTurns = raw.turns ?? raw.transcript ?? raw.utterances ?? raw.messages;
  if (!Array.isArray(rawTurns)) return { ok: false, error: 'turns/transcript is not an array', findings, warnings, callId };
  if (rawTurns.length === 0) return { ok: false, error: 'call has zero turns', findings, warnings, callId };

  let list = rawTurns;
  if (list.length > limits.max_turns) {
    findings.push({ rule_id: 'SYS_INPUT_TRUNCATED', severity: 'high', turn: limits.max_turns, note: `${list.length} turns, only first ${limits.max_turns} audited` });
    list = list.slice(0, limits.max_turns);
  }

  const turns = [];
  let unknownSpeaker = false;
  list.forEach((t, i) => {
    if (t === null || typeof t !== 'object' || Array.isArray(t)) {
      findings.push({ rule_id: 'SYS_MALFORMED_TURN', severity: 'high', turn: i, note: 'turn is not an object' });
      turns.push({ speaker: 'agent', text: '' });
      return;
    }
    const sp = String(t.speaker ?? t.role ?? t.channel ?? t.from ?? '').trim().toLowerCase();
    let speaker;
    if (AGENT.has(sp)) speaker = 'agent';
    else if (CUSTOMER.has(sp)) speaker = 'customer';
    else { speaker = 'agent'; unknownSpeaker = true; } // fail-closed: audit unknown speech as agent speech

    const tv = t.text ?? t.content ?? t.utterance ?? t.transcript;
    let text = str(tv);
    if (text === undefined) {
      if (tv !== undefined && tv !== null) findings.push({ rule_id: 'SYS_MALFORMED_TURN', severity: 'high', turn: i, note: 'turn text is not a string' });
      text = '';
    }
    if (text.length > limits.max_chars_per_turn) {
      findings.push({ rule_id: 'SYS_INPUT_TRUNCATED', severity: 'high', turn: i, note: `turn has ${text.length} chars, audited first ${limits.max_chars_per_turn}` });
      text = text.slice(0, limits.max_chars_per_turn);
    }
    turns.push({ speaker, text });
  });
  if (unknownSpeaker) warnings.push('unknown speaker label(s) treated as agent');

  const events = [];
  if (Array.isArray(raw.events)) {
    for (const e of raw.events) {
      if (e && typeof e === 'object' && typeof e.type === 'string' && Number.isInteger(e.at_turn)) events.push({ type: e.type, at_turn: e.at_turn });
      else warnings.push('ignored malformed event');
    }
  }
  if (Number.isInteger(meta.identity_verified_at_turn)) events.push({ type: 'identity_verified', at_turn: meta.identity_verified_at_turn });

  const startedAt = raw.started_at ?? raw.start_time ?? raw.timestamp ?? meta.started_at ?? null;
  const campaign = str(meta.campaign ?? raw.campaign);
  const product = str(meta.product ?? raw.product);

  const call = {
    call_id: callId,
    started_at: typeof startedAt === 'string' || typeof startedAt === 'number' ? startedAt : null,
    campaign: campaign ? campaign.toLowerCase() : null,
    product: product ? product.toLowerCase() : null,
    events: events.sort((a, b) => a.at_turn - b.at_turn || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0)),
    turns,
  };
  return { ok: true, call, findings, warnings, callId };
}

module.exports = { normalizeCall };
