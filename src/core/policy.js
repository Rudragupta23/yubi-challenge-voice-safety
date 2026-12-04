'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULT_POLICY_PATH = path.join(__dirname, '..', '..', 'config', 'policy-pack.v1.json');

const REQUIRED = ['policy_version', 'timezone_offset_minutes', 'limits', 'severity_weights', 'status_rules'];

/** Load + validate a policy pack. Throws on invalid config (fail fast at startup, not per call). */
function loadPolicy(file = process.env.POLICY_PATH || DEFAULT_POLICY_PATH) {
  const policy = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of REQUIRED) if (!(k in policy)) throw new Error(`policy pack missing "${k}"`);
  for (const sev of ['critical', 'high', 'medium', 'low', 'info']) {
    if (typeof policy.severity_weights[sev] !== 'number') throw new Error(`severity weight for ${sev} missing`);
  }
  return policy;
}

module.exports = { loadPolicy, DEFAULT_POLICY_PATH };
