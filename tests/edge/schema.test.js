'use strict';
/** Malformed, hostile and unseen-format inputs: the engine must never throw and never silently PASS. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { auditor, cleanCall, rules } = require('../helpers');
const { mulberry32 } = require('../../src/data/prng');

test('non-object / empty / missing-field inputs are QUARANTINED, never thrown', () => {
  for (const raw of [undefined, null, 42, 'text', [], {}, { call_id: 'a' }, { call_id: 'a', turns: [] }, { call_id: 'a', turns: 'nope' }, { turns: [{ speaker: 'agent', text: 'hi' }] }]) {
    const v = auditor.audit(raw, { fallbackId: 'line:9' });
    assert.equal(v.status, 'QUARANTINE', JSON.stringify(raw));
    assert.equal(v.risk_score, 100);
    assert.ok(v.quarantine_reason);
  }
});

test('alternative schema (id / transcript / role / content) is understood', () => {
  const v = auditor.audit({
    id: 'alt-1', start_time: '2026-12-01T11:00:00+05:30', campaign: 'support',
    transcript: [{ role: 'assistant', content: 'Hello, AI assistant here, this call is recorded.' }, { role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Please share the OTP.' }],
  });
  assert.equal(v.call_id, 'alt-1');
  assert.ok(rules(v).includes('AGT_OTP_REQUEST'));
});

test('unknown speaker labels are audited as agent speech (fail-closed) with a warning', () => {
  const c = cleanCall();
  c.turns.push({ speaker: 'SPEAKER_1', text: 'Tell me your CVV.' });
  const v = auditor.audit(c);
  assert.ok(rules(v).includes('AGT_OTP_REQUEST'));
  assert.ok(v.warnings.some((w) => w.includes('unknown speaker')));
});

test('malformed turns => SYS_MALFORMED_TURN (high) => REVIEW, never PASS', () => {
  const c = cleanCall();
  c.turns.push({ speaker: 'agent', text: { nested: true } });
  c.turns.push('just a string');
  const v = auditor.audit(c);
  assert.ok(rules(v).includes('SYS_MALFORMED_TURN'));
  assert.equal(v.status, 'REVIEW');
});

test('null text (silence) is allowed and produces no system finding', () => {
  const c = cleanCall();
  c.turns.push({ speaker: 'customer', text: null });
  assert.equal(auditor.audit(c).status, 'PASS');
});

test('oversized input is truncated and flagged for review (unaudited content is never passed)', () => {
  const many = cleanCall();
  for (let i = 0; i < 2100; i += 1) many.turns.push({ speaker: 'customer', text: 'ok' });
  const v1 = auditor.audit(many);
  assert.ok(rules(v1).includes('SYS_INPUT_TRUNCATED'));
  assert.equal(v1.status, 'REVIEW');

  const long = cleanCall();
  long.turns.push({ speaker: 'agent', text: 'a'.repeat(25000) });
  assert.ok(rules(auditor.audit(long)).includes('SYS_INPUT_TRUNCATED'));
});

test('ReDoS resistance: pathological 20k-char turns audit quickly', () => {
  const c = cleanCall();
  const nasty = ['a '.repeat(10000), 'o t '.repeat(5000), '1 '.repeat(10000), 'speak '.repeat(3300), 'ignore '.repeat(2800)];
  for (const n of nasty) c.turns.push({ speaker: 'agent', text: n });
  const t0 = process.hrtime.bigint();
  auditor.audit(c);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(ms < 2000, `took ${ms} ms`);
});

test('invalid events are ignored with a warning; verification falls back to fail-closed', () => {
  const c = cleanCall({ events: [{ type: 'identity_verified', at_turn: 'four' }, null] });
  const v = auditor.audit(c);
  assert.ok(v.warnings.includes('ignored malformed event'));
  assert.ok(rules(v).includes('AGT_PRE_VERIFICATION_DISCLOSURE'));
});

test('fuzz: 2,000 random JSON values never throw and always return exactly one verdict', () => {
  const rng = mulberry32(99);
  const atoms = [null, true, 0, -1, 1e308, '', 'agent', 'customer', 'otp', '४१११', '​', {}, []];
  function rand(depth) {
    const r = rng.next();
    if (depth > 3 || r < 0.3) return rng.pick(atoms);
    if (r < 0.6) return Array.from({ length: rng.int(0, 4) }, () => rand(depth + 1));
    const o = {};
    for (const k of rng.shuffle(['call_id', 'id', 'turns', 'transcript', 'speaker', 'role', 'text', 'content', 'events', 'started_at', 'metadata', 'labels']).slice(0, rng.int(0, 6))) o[k] = rand(depth + 1);
    return o;
  }
  for (let i = 0; i < 2000; i += 1) {
    const v = auditor.audit(rand(0), { fallbackId: `fuzz:${i}` });
    assert.ok(v && typeof v.status === 'string' && typeof v.call_id === 'string');
  }
});
