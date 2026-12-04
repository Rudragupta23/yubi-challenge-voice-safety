'use strict';
const { loadPolicy } = require('../core/policy');
const { createAuditor } = require('../core/auditor');
const { judgeFromEnv } = require('../llm/judge');
const { createApp } = require('./app');

const policy = loadPolicy();
const judge = judgeFromEnv(policy, createAuditor({ policy }).rules);
const port = Number(process.env.PORT || 8080);

const server = createApp({ policy, judge }).listen(port, '0.0.0.0', () => {
  console.log(`voice-safety auditor listening on http://localhost:${port}  (policy ${policy.policy_version}, LLM judge ${judge ? 'ON' : 'OFF'})`);
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
