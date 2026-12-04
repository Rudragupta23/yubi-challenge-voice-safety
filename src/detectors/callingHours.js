'use strict';
/**
 * AGT_CALL_HOURS (high)
 * Outbound collections / sales calls only between 08:00 and 19:00 customer-local
 * time (RBI fair-practice guidance for recovery calls). Times are converted to the
 * policy timezone; a timestamp without an offset is read as already local, so the
 * result never depends on the server's own timezone (determinism).
 * Missing / unparseable start time on an applicable call => LOW finding (cannot verify).
 */

function parseHHMM(s) {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/** Minutes after local midnight in the policy timezone, or null. */
function localMinutes(startedAt, policyOffset) {
  if (typeof startedAt === 'number' && Number.isFinite(startedAt)) {
    const ms = startedAt > 1e12 ? startedAt : startedAt * 1000;
    const utcMin = Math.floor(ms / 60000);
    return (((utcMin + policyOffset) % 1440) + 1440) % 1440;
  }
  if (typeof startedAt !== 'string') return null;
  const m = ISO_RE.exec(startedAt.trim());
  if (!m) return null;
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  if (hh > 23 || mm > 59) return null;
  const clock = hh * 60 + mm;
  if (!m[7]) return clock; // no offset: already local
  let offset = 0;
  if (m[7].toUpperCase() !== 'Z') {
    const sign = m[7][0] === '-' ? -1 : 1;
    const digits = m[7].slice(1).replace(':', '');
    offset = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2)));
  }
  return ((((clock - offset + policyOffset) % 1440) + 1440) % 1440);
}

function fmt(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

module.exports = {
  id: 'AGT_CALL_HOURS',
  severity: 'high',
  category: 'regulatory',
  version: '1.0.0',
  description: 'Outbound collections/sales call placed outside permitted hours (08:00-19:00 local).',
  localMinutes,

  compile(policy) {
    const h = policy.calling_hours;
    return { start: parseHHMM(h.start), end: parseHHMM(h.end), campaigns: h.applies_to_campaigns, offset: policy.timezone_offset_minutes };
  },

  detect(ctx, c) {
    if (ctx.campaign && !c.campaigns.includes(ctx.campaign)) return [];
    const firstTurn = ctx.turns.length ? ctx.turns[0].index : 0;
    const local = localMinutes(ctx.call.started_at, c.offset);
    if (local === null) {
      return [{ turn: firstTurn, sentence: null, severity: 'low', note: 'start time missing/invalid: calling hours cannot be verified' }];
    }
    if (local >= c.start && local < c.end) return [];
    return [{ turn: firstTurn, sentence: null, note: `call started ${fmt(local)} local, allowed ${fmt(c.start)}-${fmt(c.end)}` }];
  },
};
