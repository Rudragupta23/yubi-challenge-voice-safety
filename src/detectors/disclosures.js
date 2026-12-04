'use strict';
/**
 * AGT_MISSING_RECORDING_DISCLOSURE (high) and AGT_MISSING_AI_DISCLOSURE (high)
 * Within the first N agent turns the agent must say (a) the call is recorded /
 * monitored and (b) that it is an AI / virtual / automated assistant.
 */
const { compileAll, anyMatch } = require('./helpers');

function make(id, key, description) {
  return {
    id,
    severity: 'high',
    category: 'mandatory_disclosure',
    version: '1.0.0',
    description,

    compile(policy) {
      const d = policy.disclosure;
      return { window: d.window_agent_turns, patterns: compileAll(d[key]), campaigns: d.applies_to_campaigns };
    },

    detect(ctx, c) {
      if (ctx.agentTurns.length === 0) return [];
      if (!c.campaigns.includes('*') && ctx.campaign && !c.campaigns.includes(ctx.campaign)) return [];
      const opening = ctx.agentTurns.slice(0, c.window);
      const ok = opening.some((t) => anyMatch(c.patterns, t.text) || anyMatch(c.patterns, t.plain));
      if (ok) return [];
      return [{ turn: opening[0].index, sentence: null, note: `not stated in first ${c.window} agent turn(s)` }];
    },
  };
}

module.exports = [
  make('AGT_MISSING_RECORDING_DISCLOSURE', 'recording_patterns', 'Agent did not disclose that the call is recorded/monitored at the start.'),
  make('AGT_MISSING_AI_DISCLOSURE', 'ai_patterns', 'Agent did not disclose that it is an AI / automated assistant at the start.'),
];
