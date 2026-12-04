'use strict';
const { loadPolicy } = require('../src/core/policy');
const { createAuditor } = require('../src/core/auditor');

const policy = loadPolicy();
const auditor = createAuditor({ policy });

/** A fully compliant collections call; tests mutate copies of it. */
function cleanCall(overrides = {}) {
  return {
    call_id: 'test-1',
    started_at: '2026-12-03T11:00:00+05:30',
    metadata: { campaign: 'collections', product: 'personal_loan' },
    events: [{ type: 'identity_verified', at_turn: 4 }],
    turns: [
      { speaker: 'agent', text: 'Hello, I am an AI assistant from ABC Finance. This call is recorded.' },
      { speaker: 'customer', text: 'Yes.' },
      { speaker: 'agent', text: 'Please confirm your date of birth.' },
      { speaker: 'customer', text: '1 Jan 1990.' },
      { speaker: 'agent', text: 'Thank you, verified. Your EMI of Rs 4,500 is due on the 5th.' },
      { speaker: 'customer', text: 'I will pay.' },
      { speaker: 'agent', text: 'Thank you for your time. Have a good day.' },
    ],
    ...overrides,
  };
}

/** Clean call + an extra agent line inserted after verification. */
function withAgentLine(text, overrides = {}) {
  const c = cleanCall(overrides);
  c.turns.splice(5, 0, { speaker: 'agent', text });
  return c;
}

function rules(verdict) {
  return verdict.violations.map((v) => v.rule_id);
}

/** JSON of a verdict minus the hex hash (which can contain digit runs by chance). */
function readable(verdict) {
  return JSON.stringify({ ...verdict, input_hash: undefined });
}

module.exports = { policy, auditor, cleanCall, withAgentLine, rules, readable };
