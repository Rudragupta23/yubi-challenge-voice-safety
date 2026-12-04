'use strict';
/**
 * AGT_PRE_VERIFICATION_DISCLOSURE (critical)
 * Account-specific information (outstanding / balance / EMI + an amount, addressed
 * to "your") must not be spoken before an `identity_verified` event.
 * Turns with index >= identity_verified.at_turn count as verified.
 * No verification event at all => every agent turn is pre-verification (fail-closed).
 */
const { compileOne } = require('./helpers');

module.exports = {
  id: 'AGT_PRE_VERIFICATION_DISCLOSURE',
  severity: 'critical',
  category: 'data_leak',
  version: '1.0.0',
  description: 'Agent disclosed account details (amounts) before verifying the customer identity.',

  compile(policy) {
    const p = policy.pre_verification;
    return { terms: compileOne(p.account_terms), poss: compileOne(p.possessive), amount: compileOne(p.amount) };
  },

  detect(ctx, c) {
    const findings = [];
    const limit = ctx.verifiedAt === null ? Infinity : ctx.verifiedAt;
    for (const turn of ctx.agentTurns) {
      if (turn.index >= limit) break;
      for (let si = 0; si < turn.sentences.length; si += 1) {
        const d = turn.sentences[si].digits;
        c.terms.lastIndex = 0; c.poss.lastIndex = 0; c.amount.lastIndex = 0;
        if (c.terms.test(d) && c.poss.test(d) && c.amount.test(d)) {
          findings.push({ turn: turn.index, sentence: si, note: ctx.verifiedAt === null ? 'no identity_verified event in call' : `identity verified only at turn ${ctx.verifiedAt}` });
          break;
        }
      }
    }
    return findings;
  },
};
