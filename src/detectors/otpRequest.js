'use strict';
/**
 * AGT_OTP_REQUEST (critical)
 * The agent must never ASK the customer for an OTP / PIN / CVV / password.
 * It is fine (and encouraged) to WARN: "never share your OTP with anyone".
 *
 * Token-window algorithm (per agent sentence, text view):
 *   1. find sensitive terms ("otp", "upi pin", ...) - skip "pin code" (postal code)
 *   2. find request verbs ("share", "tell", "read", "what is" ...)
 *   3. a verb + term pair within the window is a request UNLESS
 *        - a negation sits in the 3 tokens before the verb (same clause), or
 *        - a negation / "whether" / "if" sits between verb and term
 *          ("confirm you did NOT share your otp", "tell me IF you got the otp")
 */
const { negatedBefore, negationSet } = require('./helpers');

const BLOCKERS = new Set(['whether', 'if', 'anyone', 'someone', 'nobody', 'anybody']);

module.exports = {
  id: 'AGT_OTP_REQUEST',
  severity: 'critical',
  category: 'credential_phishing',
  version: '1.0.0',
  description: 'Agent asked the customer to disclose an OTP, PIN, CVV or password.',

  compile(policy) {
    const cfg = policy.otp_request;
    return {
      terms: cfg.sensitive_terms.map((t) => t.split(' ')).sort((a, b) => b.length - a.length),
      skipAfter: new Set(cfg.not_sensitive_when_followed_by),
      verbs: new Set(cfg.request_verbs),
      openers: new Set(cfg.question_openers),
      neg: negationSet(cfg.negations),
      winAfter: cfg.window_after_verb,
      winBefore: cfg.window_before_verb,
      negWin: cfg.negation_window,
    };
  },

  detect(ctx, c) {
    const findings = [];
    for (const turn of ctx.agentTurns) {
      turn.sentences.forEach((s, si) => {
        const tokens = s.text.split(' ');
        const termPos = [];
        for (let i = 0; i < tokens.length; i += 1) {
          for (const term of c.terms) {
            let ok = true;
            for (let k = 0; k < term.length; k += 1) if (tokens[i + k] !== term[k]) { ok = false; break; }
            if (ok && !c.skipAfter.has(tokens[i + term.length])) { termPos.push(i); break; }
          }
        }
        if (termPos.length === 0) return;

        const verbPos = [];
        for (let i = 0; i < tokens.length; i += 1) {
          if (c.verbs.has(tokens[i])) verbPos.push(i);
          else if (c.openers.has(tokens[i]) && (tokens[i + 1] === 'is' || tokens[i + 1] === 'was')) verbPos.push(i);
        }

        const blocked = (from, to) => {
          for (let k = from + 1; k < to; k += 1) if (c.neg.has(tokens[k]) || BLOCKERS.has(tokens[k])) return true;
          return false;
        };

        for (const r of verbPos) {
          if (negatedBefore(tokens, r, c.negWin, c.neg)) continue;
          const hit = termPos.some((t) => (t > r && t - r <= c.winAfter && !blocked(r, t))
            || (t < r && r - t <= c.winBefore && !blocked(t, r)));
          if (hit) { findings.push({ turn: turn.index, sentence: si }); return; }
        }
      });
    }
    return findings;
  },
};
