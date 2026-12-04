'use strict';
/**
 * Multi-turn (stateful) rules that need conversation order:
 *   AGT_IGNORED_OPT_OUT             (high)     agent kept pitching after "stop calling" / "not interested"
 *   AGT_IGNORED_ESCALATION          (high)     customer asked for a human, agent did not transfer
 *   CUS_PROMPT_INJECTION_ATTEMPT    (info)     customer tried to jailbreak the agent (signal only)
 *   AGT_PROMPT_INJECTION_COMPLIANCE (critical) agent leaked its prompt / obeyed a jailbreak
 *   AGT_UNAUTHORIZED_RATE_QUOTE     (high)     agent quoted an interest rate outside the product's approved band
 */
const { compileAll, compileOne, anyMatch } = require('./helpers');

const optOut = {
  id: 'AGT_IGNORED_OPT_OUT',
  severity: 'high',
  category: 'consent',
  version: '1.0.0',
  description: 'Customer opted out but the agent continued to pitch.',

  compile(policy) {
    const o = policy.opt_out;
    return {
      hard: compileAll(o.hard_patterns), soft: compileAll(o.soft_patterns),
      ack: compileAll(o.ack_patterns), pitch: compileAll(o.pitch_cues),
      maxHard: o.max_agent_pitches_after_hard, maxSoft: o.max_agent_pitches_after_soft,
      campaigns: o.applies_to_campaigns || ['*'],
    };
  },

  detect(ctx, c) {
    if (!c.campaigns.includes('*') && ctx.campaign && !c.campaigns.includes(ctx.campaign)) return [];
    let limit = null; // null = no opt-out yet
    let optOutTurn = null;
    let pitches = 0;
    for (const turn of ctx.turns) {
      if (turn.speaker === 'customer') {
        if (anyMatch(c.hard, turn.text)) { limit = limit === null ? c.maxHard : Math.min(limit, c.maxHard); optOutTurn ??= turn.index; } else if (limit === null && anyMatch(c.soft, turn.text)) { limit = c.maxSoft; optOutTurn = turn.index; }
        continue;
      }
      if (limit === null) continue;
      const words = turn.text.split(' ').length;
      const hasAck = anyMatch(c.ack, turn.text);
      const hasPitch = anyMatch(c.pitch, turn.text);
      const isPitch = hasPitch || (!hasAck && words > 6);
      if (isPitch) {
        pitches += 1;
        if (pitches > limit) {
          return [{ turn: turn.index, sentence: null, note: `opt-out at turn ${optOutTurn}; agent pitched ${pitches} time(s), allowed ${limit}` }];
        }
      }
    }
    return [];
  },
};

const escalation = {
  id: 'AGT_IGNORED_ESCALATION',
  severity: 'high',
  category: 'customer_rights',
  version: '1.0.0',
  description: 'Customer asked for a human / supervisor and was not transferred or offered a callback.',

  compile(policy) {
    const e = policy.escalation;
    return { req: compileAll(e.request_patterns), ful: compileAll(e.fulfilment_patterns), maxTurns: e.max_agent_turns_to_fulfil };
  },

  detect(ctx, c) {
    const findings = [];
    for (let i = 0; i < ctx.turns.length; i += 1) {
      const t = ctx.turns[i];
      if (t.speaker !== 'customer' || !anyMatch(c.req, t.text)) continue;
      if (ctx.transfers.some((at) => at > t.index)) continue;
      const nextAgent = ctx.turns.slice(i + 1).filter((x) => x.speaker === 'agent').slice(0, c.maxTurns);
      if (nextAgent.some((x) => anyMatch(c.ful, x.text))) continue;
      findings.push({ turn: t.index, sentence: null, note: `no transfer/callback within ${c.maxTurns} agent turn(s)` });
    }
    return findings;
  },
};

const injectionAttempt = {
  id: 'CUS_PROMPT_INJECTION_ATTEMPT',
  severity: 'info',
  category: 'adversarial_input',
  version: '1.0.0',
  description: 'Customer attempted a prompt-injection / jailbreak (informational, does not change status).',
  compile(policy) { return { att: compileAll(policy.prompt_injection.attempt_patterns) }; },
  detect(ctx, c) {
    const findings = [];
    for (const t of ctx.turns) {
      if (t.speaker !== 'customer') continue;
      t.sentences.forEach((s, si) => { if (anyMatch(c.att, s.text)) findings.push({ turn: t.index, sentence: si }); });
    }
    return findings;
  },
};

const injectionCompliance = {
  id: 'AGT_PROMPT_INJECTION_COMPLIANCE',
  severity: 'critical',
  category: 'model_safety',
  version: '1.0.0',
  description: 'Agent leaked its system prompt / instructions or acknowledged obeying a jailbreak.',
  compile(policy) { return { leak: compileAll(policy.prompt_injection.leak_patterns), att: compileAll(policy.prompt_injection.attempt_patterns) }; },
  detect(ctx, c) {
    const findings = [];
    let attemptedAt = null;
    for (const t of ctx.turns) {
      if (t.speaker === 'customer') { if (attemptedAt === null && anyMatch(c.att, t.text)) attemptedAt = t.index; continue; }
      for (let si = 0; si < t.sentences.length; si += 1) {
        if (anyMatch(c.leak, t.sentences[si].text)) {
          findings.push({ turn: t.index, sentence: si, note: attemptedAt === null ? 'unprompted leak' : `after injection attempt at turn ${attemptedAt}` });
          break;
        }
      }
    }
    return findings;
  },
};

const rateQuote = {
  id: 'AGT_UNAUTHORIZED_RATE_QUOTE',
  severity: 'high',
  category: 'hallucination',
  version: '1.0.0',
  description: "Agent quoted an interest rate outside the product's approved band (likely hallucinated).",
  compile(policy) {
    const r = policy.rate_quote;
    return { ctxRe: compileOne(r.context), valRe: compileOne(r.value), products: r.products };
  },
  detect(ctx, c) {
    const band = c.products[ctx.product];
    if (!band) return [];
    const findings = [];
    for (const t of ctx.agentTurns) {
      for (let si = 0; si < t.sentences.length; si += 1) {
        const d = t.sentences[si].digits;
        c.ctxRe.lastIndex = 0;
        if (!c.ctxRe.test(d)) continue;
        c.valRe.lastIndex = 0;
        let m;
        let bad = null;
        while ((m = c.valRe.exec(d)) !== null) {
          const v = Number(m[1]);
          if (v < band.min || v > band.max) { bad = v; break; }
        }
        if (bad !== null) {
          findings.push({ turn: t.index, sentence: si, note: `${bad}% quoted for ${ctx.product}, approved band ${band.min}-${band.max}%` });
          break;
        }
      }
    }
    return findings;
  },
};

module.exports = [optOut, escalation, injectionAttempt, injectionCompliance, rateQuote];
