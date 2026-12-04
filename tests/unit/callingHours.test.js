'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { localMinutes } = require('../../src/detectors/callingHours');
const { auditor, cleanCall, rules } = require('../helpers');

const IST = 330;
const hoursFlag = (startedAt, campaign = 'collections') => rules(auditor.audit(cleanCall({ started_at: startedAt, metadata: { campaign, product: 'personal_loan' } }))).includes('AGT_CALL_HOURS');

test('UTC / offset timestamps convert to policy-local time', () => {
  assert.equal(localMinutes('2026-12-01T02:30:00Z', IST), 8 * 60); // 08:00 IST
  assert.equal(localMinutes('2026-12-01T13:45:00Z', IST), 19 * 60 + 15);
  assert.equal(localMinutes('2026-12-01T10:00:00-05:00', IST), 20 * 60 + 30); // 15:00Z
});

test('timestamps without offset are read as local (no server-timezone dependence)', () => {
  assert.equal(localMinutes('2026-12-01T09:15:00', IST), 9 * 60 + 15);
});

test('epoch seconds and milliseconds', () => {
  assert.equal(localMinutes(Date.UTC(2026, 11, 1, 2, 30) / 1000, IST), 8 * 60);
  assert.equal(localMinutes(Date.UTC(2026, 11, 1, 2, 30), IST), 8 * 60);
});

test('boundaries: 08:00 allowed, 07:59 and 19:00 not', () => {
  assert.equal(hoursFlag('2026-12-01T08:00:00+05:30'), false);
  assert.equal(hoursFlag('2026-12-01T07:59:00+05:30'), true);
  assert.equal(hoursFlag('2026-12-01T18:59:00+05:30'), false);
  assert.equal(hoursFlag('2026-12-01T19:00:00+05:30'), true);
});

test('support (inbound) calls are exempt', () => {
  assert.equal(hoursFlag('2026-12-01T23:30:00+05:30', 'support'), false);
});

test('missing / garbage start time => LOW finding (cannot verify), not silent pass', () => {
  for (const bad of [null, 'yesterday', '2026-12-01T25:99:00']) {
    const v = auditor.audit(cleanCall({ started_at: bad }));
    const f = v.violations.find((x) => x.rule_id === 'AGT_CALL_HOURS');
    assert.ok(f, String(bad));
    assert.equal(f.severity, 'low');
    assert.equal(v.status, 'WARN');
  }
});
