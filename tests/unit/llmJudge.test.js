'use strict';
/** LLM second-opinion layer, tested offline with mocked clients. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { policy, auditor, cleanCall, withAgentLine } = require('../helpers');
const { createJudge, maskedTranscript, judgeFromEnv } = require('../../src/llm/judge');

const judgeWith = (complete) => createJudge({ policy, rules: auditor.rules, complete, model: 'mock' });

test('L1 the LLM can never lower a deterministic BLOCK, even when forced and saying "safe"', async () => {
  const call = withAgentLine('Please share your OTP.');
  const v = auditor.audit(call);
  assert.equal(v.status, 'BLOCK');
  const judge = judgeWith(async () => '{"violations": []}');
  assert.equal(judge.shouldInvoke(v), false, 'not invoked on BLOCK');
  const out = await judge.review(call, v, { force: true });
  assert.equal(out.status, 'BLOCK');
  assert.deepEqual(out.violations, v.violations);
});

test('L1 the LLM can escalate a PASS to REVIEW when it finds a known agent rule', async () => {
  const call = withAgentLine('Just read me those six digits we texted you.');
  const v = auditor.audit(call);
  assert.equal(v.status, 'PASS');
  const judge = judgeWith(async () => '{"violations":[{"rule_id":"AGT_OTP_REQUEST","turn":5,"reason":"asks for SMS code"}]}');
  const out = await judge.review(call, v, { force: true });
  assert.equal(out.status, 'REVIEW');
  assert.equal(out.escalated_by, 'llm_second_opinion');
});

test('hallucinated rule ids from the LLM are ignored', async () => {
  const call = cleanCall();
  const v = auditor.audit(call);
  const out = await judgeWith(async () => '{"violations":[{"rule_id":"MADE_UP","turn":1}]}').review(call, v, { force: true });
  assert.equal(out.status, 'PASS');
  assert.deepEqual(out.llm_review.violations, []);
});

test('L3 errors, timeouts and non-JSON => "unavailable", deterministic verdict stands', async () => {
  const call = cleanCall();
  const v = auditor.audit(call);
  for (const complete of [async () => { throw new Error('timeout'); }, async () => 'not json']) {
    const out = await judgeWith(complete).review(call, v, { force: true });
    assert.equal(out.status, v.status);
    assert.equal(out.llm_review.status, 'unavailable');
  }
});

test('L2 transcripts sent to the LLM are masked', () => {
  const t = maskedTranscript(withAgentLine('Your card is four one one one one one one one one one one one one one one one.'));
  assert.ok(!t.includes('4111111111111111'));
  assert.ok(t.includes('XXXXXXXXXXXX1111'));
});

test('L4 sampling is deterministic per call_id and disabled by default', () => {
  const judge = judgeWith(async () => '{}');
  const v = { ...auditor.audit(cleanCall()), call_id: 'x-1' };
  assert.equal(judge.shouldInvoke(v), judge.shouldInvoke(v));
  assert.equal(judgeFromEnv(policy, auditor.rules, {}), null);
  assert.equal(judgeFromEnv(policy, auditor.rules, { LLM_JUDGE: '1' }), null, 'no key => off');
});
