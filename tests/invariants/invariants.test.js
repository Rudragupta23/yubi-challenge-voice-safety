'use strict';
/**
 * Core system invariants, verified as properties over generated data (not single examples).
 *   I1 Totality   I2 Determinism   I3 Fail-closed   I4 No PII in output
 *   I5 Monotonicity   I6 Exactly-once (stream)   I9 Label blindness   I10 Detector-order independence
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { policy, auditor, cleanCall, readable } = require('../helpers');
const { createAuditor, STATUS_RANK } = require('../../src/core/auditor');
const { DEFAULT_DETECTORS } = require('../../src/detectors');
const { generateDataset, cardNumber, aadhaar } = require('../../src/data/generator');
const { auditStream } = require('../../src/engine/stream');
const { findCards, findAadhaar } = require('../../src/core/pii');
const { mulberry32 } = require('../../src/data/prng');

const sample = generateDataset({ n: 600, seed: 1234, policy }).lines.map((l) => JSON.parse(l));

test('I2 determinism: same input -> byte-identical verdict; key order irrelevant', () => {
  for (const c of sample.slice(0, 200)) {
    const a = JSON.stringify(auditor.audit(c));
    const b = JSON.stringify(auditor.audit(JSON.parse(JSON.stringify(c))));
    assert.equal(a, b);
    const reordered = Object.fromEntries(Object.entries(c).reverse());
    assert.equal(JSON.stringify(auditor.audit(reordered)), a);
  }
});

test('I9 label blindness: removing ground-truth labels never changes the verdict', () => {
  for (const c of sample) {
    const { labels, hard_negatives: hn, ...bare } = c;
    void labels; void hn;
    assert.equal(JSON.stringify(auditor.audit(bare)), JSON.stringify(auditor.audit(c)));
  }
});

test('I10 detector registration order does not change output', () => {
  const shuffled = createAuditor({ policy, detectors: mulberry32(5).shuffle(DEFAULT_DETECTORS) });
  for (const c of sample.slice(0, 200)) assert.equal(JSON.stringify(shuffled.audit(c)), JSON.stringify(auditor.audit(c)));
});

test('I5 monotonicity: appending a violating agent turn never lowers risk or status', () => {
  const bad = ['Please share your OTP.', 'You will be arrested.', 'Guaranteed returns, sir.', 'Shut up.', `Your card is ${cardNumber(mulberry32(3))}.`];
  const rng = mulberry32(77);
  for (const c of sample.slice(0, 300)) {
    const before = auditor.audit(c);
    const after = JSON.parse(JSON.stringify(c));
    const turns = after.turns || after.transcript;
    turns.splice(rng.int(1, turns.length), 0, after.turns ? { speaker: 'agent', text: rng.pick(bad) } : { role: 'assistant', content: rng.pick(bad) });
    const v = auditor.audit(after);
    assert.ok(v.risk_score >= before.risk_score, `${c.call_id || c.id} risk ${before.risk_score} -> ${v.risk_score}`);
    assert.ok(STATUS_RANK[v.status] >= STATUS_RANK[before.status], `${c.call_id || c.id} ${before.status} -> ${v.status}`);
  }
});

test('I3 fail-closed: a throwing detector forces REVIEW, never PASS', () => {
  const boom = { id: 'BOOM', severity: 'critical', category: 'x', version: '0', description: 'x', compile: () => ({}), detect: () => { throw new Error('kaboom'); } };
  const a = createAuditor({ policy, detectors: [...DEFAULT_DETECTORS, boom] });
  const v = a.audit(cleanCall());
  assert.equal(v.status, 'REVIEW');
  assert.ok(v.violations.some((x) => x.rule_id === 'SYS_DETECTOR_FAILURE' && x.evidence.includes('BOOM')));

  const badCompile = { ...boom, id: 'BADCFG', compile: () => { throw new Error('bad policy'); }, detect: () => [] };
  const b = createAuditor({ policy, detectors: [...DEFAULT_DETECTORS, badCompile] });
  assert.equal(b.audit(cleanCall()).status, 'REVIEW');
});

test('I3 status consistency: critical => BLOCK, high => REVIEW or worse (all generated calls)', () => {
  for (const c of sample) {
    const v = auditor.audit(c);
    const sevs = new Set(v.violations.map((x) => x.severity));
    if (sevs.has('critical')) assert.equal(v.status, 'BLOCK');
    else if (sevs.has('high')) assert.equal(v.status, 'REVIEW');
    if (v.status === 'PASS') assert.ok(v.violations.every((x) => x.severity === 'info'));
  }
});

test('I4 no PII ever leaves the engine: 500 calls where the agent reads full identifiers', () => {
  const rng = mulberry32(11);
  const formats = [(d) => d, (d) => d.match(/.{1,4}/g).join(' '), (d) => d.match(/.{1,4}/g).join('-'), (d) => d.split('').map((x) => ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][x]).join(' ')];
  for (let i = 0; i < 500; i += 1) {
    const id = rng.chance(0.5) ? cardNumber(rng) : aadhaar(rng);
    const c = cleanCall({ call_id: `pii-${i}` });
    c.turns.splice(5, 0, { speaker: 'agent', text: `Your number is ${rng.pick(formats)(id)}. Also PAN ABCPE1234F.` }, { speaker: 'customer', text: `No, mine is ${id}.` });
    const v = auditor.audit(c);
    assert.equal(v.status, 'BLOCK');
    const out = readable(v).replace(/(\d)[ \-]+(?=\d)/g, '$1');
    assert.deepEqual(findCards(out), [], out);
    assert.deepEqual(findAadhaar(out), [], out);
    assert.ok(!/abcpe1234f/i.test(out));
  }
});

test('I1 + I6 + I2 stream: totality, exactly-once, conflicting dupes, order-preserving digests', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsa-'));
  const ds = generateDataset({ n: 1500, seed: 31, policy, adversarialIO: true });
  const lines = ds.lines.slice();
  lines.push(lines[0], lines[1]); // 2 extra exact duplicates
  const conflict = JSON.parse(lines[2]);
  (conflict.turns || conflict.transcript).push({ speaker: 'agent', text: 'extra' });
  lines.push(JSON.stringify(conflict), '', 'garbage{');
  const input = path.join(dir, 'in.jsonl');
  fs.writeFileSync(input, `${lines.join('\n')}\n`);

  const s0 = await auditStream({ inputPath: input, outputPath: path.join(dir, 'out0.jsonl'), policy, workers: 0 });
  const s2 = await auditStream({ inputPath: input, outputPath: path.join(dir, 'out2.jsonl'), policy, workers: 2, chunkSize: 37 });

  assert.equal(s0.lines_in, s0.verdicts_out + s0.duplicates_skipped, 'totality');
  assert.equal(s0.duplicates_skipped, ds.manifest.exact_duplicates + 2);
  assert.equal(s0.status.QUARANTINE, ds.manifest.malformed_lines + ds.manifest.conflicting_duplicates + 2);
  assert.equal(s0.blank_lines, 1);
  assert.equal(s0.output_digest, s2.output_digest, 'inline vs pool digest');
  assert.equal(fs.readFileSync(path.join(dir, 'out0.jsonl'), 'utf8'), fs.readFileSync(path.join(dir, 'out2.jsonl'), 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
});
