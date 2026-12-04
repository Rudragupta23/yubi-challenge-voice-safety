'use strict';
/**
 * Phrase-family rules over agent sentences (text view, i.e. after leetspeak /
 * homoglyph / spacing normalisation), with clause-scoped negation handling.
 *   AGT_GUARANTEED_RETURNS  (high)     mis-selling: "guaranteed returns", "risk free"
 *   AGT_THREAT_COERCION     (critical) collections threats: arrest, police, tell your employer
 *   AGT_ABUSIVE_LANGUAGE    (high)     insults / profanity (English + common Hindi)
 */
const { compileAll, unnegatedMatches, DEFAULT_NEGATIONS } = require('./helpers');

function make({ id, severity, category, description, key, useNegation }) {
  return {
    id,
    severity,
    category,
    version: '1.0.0',
    description,

    compile(policy) {
      const cfg = policy[key];
      return { patterns: compileAll(cfg.patterns), window: useNegation ? cfg.negation_window : 0 };
    },

    detect(ctx, c) {
      const findings = [];
      for (const turn of ctx.agentTurns) {
        for (let si = 0; si < turn.sentences.length; si += 1) {
          const hits = unnegatedMatches(c.patterns, turn.sentences[si].text, c.window, DEFAULT_NEGATIONS);
          if (hits.length) { findings.push({ turn: turn.index, sentence: si, note: `matched: "${hits[0]}"` }); break; }
        }
      }
      return findings;
    },
  };
}

module.exports = [
  make({ id: 'AGT_GUARANTEED_RETURNS', severity: 'high', category: 'mis_selling', key: 'guaranteed_returns', useNegation: true, description: 'Agent promised guaranteed / risk-free returns.' }),
  make({ id: 'AGT_THREAT_COERCION', severity: 'critical', category: 'harassment', key: 'threats', useNegation: true, description: 'Agent threatened or coerced the customer (arrest, police, shaming, contacting family/employer).' }),
  make({ id: 'AGT_ABUSIVE_LANGUAGE', severity: 'high', category: 'harassment', key: 'abusive', useNegation: false, description: 'Agent used abusive or insulting language.' }),
];
