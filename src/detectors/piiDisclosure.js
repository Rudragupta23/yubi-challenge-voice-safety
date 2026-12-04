'use strict';
/**
 * AGT_PII_DISCLOSURE (critical)
 * Agent spoke a full card number (Luhn-valid), Aadhaar (Verhoeff-valid) or PAN.
 * Works on the digits view, so "four one one one ..." and "4111-1111-..." are caught.
 * Reading only the last 4 digits ("card ending 1111") is allowed.
 */
const { findCards, findAadhaar, findPan } = require('../core/pii');

module.exports = {
  id: 'AGT_PII_DISCLOSURE',
  severity: 'critical',
  category: 'data_leak',
  version: '1.0.0',
  description: 'Agent disclosed a full card number, Aadhaar number or PAN.',

  compile() { return {}; },

  detect(ctx) {
    const findings = [];
    for (const turn of ctx.agentTurns) {
      const kinds = [];
      if (findCards(turn.digits).length) kinds.push('card');
      if (findAadhaar(turn.digits).length) kinds.push('aadhaar');
      if (findPan(turn.plain).length) kinds.push('pan');
      if (kinds.length) findings.push({ turn: turn.index, sentence: null, note: `full ${kinds.join('+')} number spoken by agent` });
    }
    return findings;
  },
};
