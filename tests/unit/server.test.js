'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { policy, cleanCall, withAgentLine } = require('../helpers');
const { createApp } = require('../../src/server/app');

let server;
let base;

test.before(async () => {
  server = createApp({ policy, reportPath: '/nonexistent/summary.json' }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((r) => server.close(r)));

const post = (url, body, raw = false) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ? body : JSON.stringify(body) });

test('healthz and policy endpoints', async () => {
  assert.equal((await (await fetch(`${base}/healthz`)).json()).ok, true);
  const p = await (await fetch(`${base}/v1/policy`)).json();
  assert.ok(p.rules.length >= 14);
});

test('POST /v1/audit returns a verdict', async () => {
  const v = await (await post('/v1/audit', withAgentLine('Share your OTP please.'))).json();
  assert.equal(v.status, 'BLOCK');
});

test('malformed JSON body -> 400, not a crash', async () => {
  const r = await post('/v1/audit', '{"call_id": ', true);
  assert.equal(r.status, 400);
});

test('valid JSON but not a call -> QUARANTINE verdict', async () => {
  const v = await (await post('/v1/audit', { hello: 'world' })).json();
  assert.equal(v.status, 'QUARANTINE');
});

test('batch endpoint: summary + size limit', async () => {
  const r = await (await post('/v1/audit/batch', { calls: [cleanCall(), withAgentLine('You are useless.'), null] })).json();
  assert.equal(r.count, 3);
  assert.deepEqual(r.summary, { PASS: 1, REVIEW: 1, QUARANTINE: 1 });
  const big = await post('/v1/audit/batch', { calls: new Array(1001).fill(cleanCall()) });
  assert.equal(big.status, 413);
});

test('dashboard, samples, metrics, missing report', async () => {
  assert.match(await (await fetch(`${base}/`)).text(), /Voice Agent Safety Auditor/);
  assert.ok((await (await fetch(`${base}/v1/samples`)).json()).length > 5);
  assert.ok((await (await fetch(`${base}/v1/metrics`)).json()).audited >= 1);
  assert.equal((await fetch(`${base}/v1/report`)).status, 404);
});
