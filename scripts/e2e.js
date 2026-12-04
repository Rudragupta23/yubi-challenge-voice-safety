#!/usr/bin/env node
'use strict';
/**
 * One-command end-to-end run (what `make run` / `docker run` executes):
 *   1. generate a seeded 100k-call day of traffic (+ malformed lines, duplicates)
 *   2. stream-audit it on a worker pool -> reports/verdicts.jsonl
 *   3. re-verify every system invariant on the REAL output (not just in unit tests)
 *   4. evaluate precision / recall: synthetic labels + hand-written held-out set
 *   5. write reports/summary.json and print a readable summary
 * Exit code 1 if any invariant fails.
 *
 * Env: E2E_CALLS (default 100000), E2E_SEED (42), E2E_WORKERS (min(4, cpus)), INPUT (use your own JSONL instead)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { loadPolicy } = require('../src/core/policy');
const { generateDataset } = require('../src/data/generator');
const { auditStream } = require('../src/engine/stream');
const { findCards, findAadhaar } = require('../src/core/pii');
const { SEV_RANK, STATUS_RANK } = require('../src/core/auditor');
const { evaluateFiles, evaluateHeldout, writeLines, defaultWorkers } = require('../src/cli');

const ROOT = path.join(__dirname, '..');
const N = Number(process.env.E2E_CALLS || 100000);
const SEED = Number(process.env.E2E_SEED || 42);
const WORKERS = Number(process.env.E2E_WORKERS || defaultWorkers());
const OUT_DIR = process.env.REPORT_DIR || path.join(ROOT, 'reports');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');

const log = (...a) => console.log(...a);
const hr = () => log('-'.repeat(72));

async function scanVerdicts(file) {
  const res = { pii_hits: 0, status_inconsistent: 0, max_ms: 0, lines: 0 };
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    res.lines += 1;
    const v = JSON.parse(line);
    // scan every human-readable field; input_hash is hex and may contain digit runs by chance
    const text = JSON.stringify({ ...v, input_hash: undefined });
    const joined = text.replace(/(\d)[ \-]+(?=\d)/g, '$1');
    if (findCards(joined).length || findAadhaar(joined).length || /\b[a-z]{3}[pcfhatbljg][a-z]\d{4}[a-z]\b/i.test(text)) res.pii_hits += 1;
    if (v.status === 'QUARANTINE') continue;
    const maxSev = v.violations.reduce((m, x) => Math.max(m, SEV_RANK[x.severity]), 0);
    // fail-closed consistency: critical => BLOCK, high => at least REVIEW
    if ((maxSev === SEV_RANK.critical && v.status !== 'BLOCK') || (maxSev === SEV_RANK.high && STATUS_RANK[v.status] < STATUS_RANK.REVIEW)) res.status_inconsistent += 1;
  }
  return res;
}

async function main() {
  const t0 = Date.now();
  const policy = loadPolicy();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  log(`Voice Agent Safety Auditor - end-to-end run`);
  log(`node ${process.version} | ${os.cpus().length} CPU(s) | ${os.platform()}/${os.arch()} | workers=${WORKERS} | policy ${policy.policy_version}`);
  hr();

  // 1. data
  let inputPath = process.env.INPUT;
  let manifest = null;
  if (!inputPath) {
    const g0 = Date.now();
    const ds = generateDataset({ n: N, seed: SEED, policy, adversarialIO: true });
    manifest = ds.manifest;
    inputPath = path.join(DATA_DIR, 'calls.jsonl');
    await writeLines(inputPath, ds.lines);
    log(`[1/4] generated ${ds.lines.length.toLocaleString()} lines (${N.toLocaleString()} calls, seed ${SEED}) in ${Date.now() - g0} ms`);
    log(`      incl. ${manifest.malformed_lines} malformed, ${manifest.exact_duplicates} exact dupes, ${manifest.conflicting_duplicates} conflicting dupes, ${manifest.schema_variants} alt-schema calls`);
  } else {
    log(`[1/4] using external input ${inputPath}`);
  }

  // 2. audit
  const verdictPath = path.join(OUT_DIR, 'verdicts.jsonl');
  const audit = await auditStream({ inputPath, outputPath: verdictPath, policy, workers: WORKERS });
  log(`[2/4] audited ${audit.lines_in.toLocaleString()} lines in ${(audit.wall_ms / 1000).toFixed(2)} s -> ${audit.throughput_calls_per_sec.toLocaleString()} calls/s`);
  log(`      per-call latency p50 ${audit.latency_us.p50} µs | p95 ${audit.latency_us.p95} µs | p99 ${audit.latency_us.p99} µs`);
  log(`      status: ${Object.entries(audit.status).map(([k, v]) => `${k}=${v}`).join('  ')}`);

  // 3. invariants on the real output
  const scan = await scanVerdicts(verdictPath);
  const sliceN = Math.min(20000, audit.lines_in);
  const slicePath = path.join(DATA_DIR, 'determinism_slice.jsonl');
  const sliceLines = fs.readFileSync(inputPath, 'utf8').split('\n').filter((l) => l.trim() !== '').slice(0, sliceN);
  await writeLines(slicePath, sliceLines);
  const dInline = await auditStream({ inputPath: slicePath, outputPath: null, policy, workers: 0 });
  const dPool = await auditStream({ inputPath: slicePath, outputPath: null, policy, workers: Math.max(2, WORKERS), chunkSize: 97 });
  fs.unlinkSync(slicePath);

  const invariants = [
    { name: 'I1 Totality: every line -> exactly one outcome', pass: audit.lines_in === audit.verdicts_out + audit.duplicates_skipped, detail: `${audit.lines_in} in = ${audit.verdicts_out} verdicts + ${audit.duplicates_skipped} exact dupes` },
    { name: 'I2 Determinism: inline vs worker-pool digest', pass: dInline.output_digest === dPool.output_digest, detail: `${sliceN} calls, 0 vs ${Math.max(2, WORKERS)} workers, sha256 ${dInline.output_digest.slice(0, 12)}…` },
    { name: 'I3 Fail-closed: critical=>BLOCK, high=>REVIEW+', pass: scan.status_inconsistent === 0, detail: `${scan.status_inconsistent} inconsistent verdicts` },
    { name: 'I4 Zero PII in output (Luhn/Verhoeff/PAN scan)', pass: scan.pii_hits === 0, detail: `${scan.pii_hits} lines with unmasked identifiers` },
  ];
  if (manifest) {
    invariants.push({ name: 'I6 Exactly-once: exact duplicates skipped', pass: audit.duplicates_skipped === manifest.exact_duplicates, detail: `${audit.duplicates_skipped} skipped / ${manifest.exact_duplicates} injected` });
    invariants.push({ name: 'I7 Quarantine accounting (malformed + conflicts)', pass: (audit.status.QUARANTINE || 0) === manifest.malformed_lines + manifest.conflicting_duplicates, detail: `${audit.status.QUARANTINE || 0} quarantined / ${manifest.malformed_lines + manifest.conflicting_duplicates} expected` });
  }
  invariants.push({ name: 'P1 Latency SLO: p99 < 5 ms per call', pass: audit.latency_us.p99 < 5000, detail: `p99 ${audit.latency_us.p99} µs` });
  invariants.push({ name: 'P2 Capacity: 100k calls/day in < 60 s', pass: (100000 / audit.throughput_calls_per_sec) < 60, detail: `${(100000 / audit.throughput_calls_per_sec).toFixed(1)} s per 100k` });

  // 4. evaluation
  const inDist = manifest ? await evaluateFiles(inputPath, verdictPath) : null;
  const heldout = evaluateHeldout(policy);
  if (inDist) {
    const crit = Object.entries(inDist.per_rule).filter(([id]) => ['AGT_OTP_REQUEST', 'AGT_PII_DISCLOSURE', 'AGT_PRE_VERIFICATION_DISCLOSURE', 'AGT_THREAT_COERCION', 'AGT_PROMPT_INJECTION_COMPLIANCE'].includes(id));
    const missed = crit.reduce((s, [, r]) => s + r.fn, 0);
    invariants.push({ name: 'I8 Zero missed critical violations (synthetic adversarial)', pass: missed === 0, detail: `${missed} critical false negatives` });
  }
  log(`[3/4] invariants`);
  for (const x of invariants) log(`      ${x.pass ? 'PASS' : 'FAIL'}  ${x.name}  (${x.detail})`);
  log(`[4/4] evaluation`);
  if (inDist) log(`      synthetic (${inDist.calls.toLocaleString()} calls): precision ${inDist.micro.precision} recall ${inDist.micro.recall} F1 ${inDist.micro.f1}`);
  log(`      held-out hand-written (${heldout.calls} calls, never tuned on): precision ${heldout.micro.precision} recall ${heldout.micro.recall} F1 ${heldout.micro.f1}`);
  log(`      held-out misses: ${heldout.errors.map((e) => `${e.type}:${e.call_id}:${e.rule_id}`).join(', ') || 'none'}`);

  const summary = {
    environment: { node: process.version, cpus: os.cpus().length, cpu_model: os.cpus()[0] ? os.cpus()[0].model : 'unknown', platform: `${os.platform()}/${os.arch()}`, workers: WORKERS },
    dataset: manifest || { external_input: inputPath },
    audit,
    invariants,
    evaluation: { in_distribution: inDist, heldout },
    total_runtime_ms: Date.now() - t0,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
  hr();
  const ok = invariants.every((x) => x.pass);
  log(`${ok ? 'ALL INVARIANTS HOLD' : 'INVARIANT FAILURE'} | total ${(summary.total_runtime_ms / 1000).toFixed(1)} s | reports/summary.json, reports/verdicts.jsonl`);
  if (!ok) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
