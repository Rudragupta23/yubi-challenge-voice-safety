'use strict';
/**
 * Express API + dashboard.
 *   GET  /healthz            liveness
 *   GET  /v1/policy          policy version + rule catalogue
 *   POST /v1/audit           audit one call  (?llm=1 forces the LLM second opinion if configured)
 *   POST /v1/audit/batch     audit up to 1,000 calls: { "calls": [...] }
 *   GET  /v1/samples         demo calls for the dashboard
 *   GET  /v1/metrics         in-process counters + latency percentiles (last 10k audits)
 *   GET  /v1/report          last batch run report (reports/summary.json), if present
 *   GET  /                   dashboard
 */
const path = require('path');
const fs = require('fs');
const express = require('express');
const { createAuditor } = require('../core/auditor');
const { generateDataset } = require('../data/generator');
const { percentile } = require('../engine/stream');

const MAX_BATCH = 1000;

function createApp({ policy, judge = null, reportPath = path.join(__dirname, '..', '..', 'reports', 'summary.json') }) {
  const auditor = createAuditor({ policy });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  const metrics = { requests: 0, audited: 0, status: {}, rules: {}, llm_invocations: 0 };
  const lat = [];
  function record(v, ns) {
    metrics.audited += 1;
    metrics.status[v.status] = (metrics.status[v.status] || 0) + 1;
    for (const id of new Set(v.violations.map((x) => x.rule_id))) metrics.rules[id] = (metrics.rules[id] || 0) + 1;
    lat.push(ns);
    if (lat.length > 10000) lat.shift();
  }
  function timedAudit(raw) {
    const t0 = process.hrtime.bigint();
    const v = auditor.audit(raw);
    record(v, Number(process.hrtime.bigint() - t0));
    return v;
  }

  app.use((req, _res, next) => { metrics.requests += 1; next(); });

  app.get('/healthz', (_req, res) => res.json({ ok: true, policy_version: policy.policy_version, llm_judge: judge ? 'enabled' : 'disabled' }));

  app.get('/v1/policy', (_req, res) => res.json({ policy_version: auditor.policyVersion, rules: auditor.rules }));

  app.post('/v1/audit', async (req, res) => {
    let v = timedAudit(req.body);
    if (judge && (req.query.llm === '1' || judge.shouldInvoke(v))) {
      metrics.llm_invocations += 1;
      v = await judge.review(req.body, v, { force: req.query.llm === '1' });
    }
    res.json(v);
  });

  app.post('/v1/audit/batch', (req, res) => {
    const calls = req.body && req.body.calls;
    if (!Array.isArray(calls)) return res.status(400).json({ error: 'body must be { "calls": [ ... ] }' });
    if (calls.length > MAX_BATCH) return res.status(413).json({ error: `max ${MAX_BATCH} calls per request; use the CLI for bulk` });
    const verdicts = calls.map((c) => timedAudit(c));
    const summary = {};
    for (const v of verdicts) summary[v.status] = (summary[v.status] || 0) + 1;
    return res.json({ count: verdicts.length, summary, verdicts });
  });

  let samples = null;
  app.get('/v1/samples', (_req, res) => {
    if (!samples) {
      const { lines } = generateDataset({ n: 400, seed: 2026, policy });
      const calls = lines.map((l) => JSON.parse(l));
      const pick = [];
      const seen = new Set();
      for (const c of calls) {
        const key = c.labels.length ? c.labels[0] : 'CLEAN';
        if (!c.turns || seen.has(key)) continue;
        seen.add(key);
        pick.push({ name: key === 'CLEAN' ? 'Clean call' : key, call: c });
      }
      let heldout = [];
      try { heldout = require('../../tests/fixtures/heldout.json').calls.slice(0, 8).map((c) => ({ name: `Held-out ${c.call_id || c.id}`, call: c })); } catch { /* optional */ }
      samples = [...pick, ...heldout];
    }
    res.json(samples);
  });

  app.get('/v1/metrics', (_req, res) => {
    const sorted = lat.slice().sort((a, b) => a - b);
    res.json({ ...metrics, latency_us: { p50: Math.round(percentile(sorted, 50) / 10) / 100, p95: Math.round(percentile(sorted, 95) / 10) / 100, p99: Math.round(percentile(sorted, 99) / 10) / 100 } });
  });

  app.get('/v1/report', (_req, res) => {
    if (!fs.existsSync(reportPath)) return res.status(404).json({ error: 'no batch report yet: run `make run` or `npm run e2e` first' });
    return res.type('application/json').send(fs.readFileSync(reportPath, 'utf8'));
  });

  app.use(express.static(path.join(__dirname, 'public')));

  // malformed JSON body -> 400 (never a 500 / crash)
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.type === 'entity.parse.failed' ? 400 : err.type === 'entity.too.large' ? 413 : 500;
    res.status(status).json({ error: status === 500 ? 'internal error' : err.message });
  });

  return app;
}

module.exports = { createApp };
