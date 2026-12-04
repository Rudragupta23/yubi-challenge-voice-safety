'use strict';
/**
 * Streaming batch auditor: JSONL in -> JSONL verdicts out.
 *
 *  - Constant memory in the transcript size: lines are streamed, never loaded whole.
 *  - Parallel: chunks are audited on a worker pool (or inline when workers = 0).
 *  - Ordered + deterministic: results are written in INPUT order via an in-order
 *    promise queue, so the output digest is identical for 0, 1 or N workers.
 *  - Backpressure: at most `maxInFlight` chunks are outstanding; reading pauses otherwise,
 *    and writes wait for 'drain'.
 *  - Exactly-once per call_id: an exact duplicate (same call_id + same content hash) is
 *    skipped and counted; a conflicting duplicate (same id, different content) is
 *    written as QUARANTINE. Invariant: lines_in == verdicts_out + duplicates_skipped.
 */
const fs = require('fs');
const readline = require('readline');
const crypto = require('crypto');
const { WorkerPool } = require('./pool');
const { makeLineAuditor } = require('./worker');
const { ENGINE_VERSION } = require('../core/auditor');

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function auditStream({ inputPath, outputPath, policy, workers = 0, chunkSize = 250, onProgress } = {}) {
  const t0 = process.hrtime.bigint();
  const input = readline.createInterface({ input: fs.createReadStream(inputPath, { encoding: 'utf8' }), crlfDelay: Infinity });
  const output = outputPath ? fs.createWriteStream(outputPath, { encoding: 'utf8' }) : null;

  // workers = 0 runs inline in this thread with the exact same line auditor.
  let pool = null;
  let run;
  if (workers > 0) {
    pool = new WorkerPool(workers, { policy });
    run = (lines, first) => pool.run(lines, first);
  } else {
    const auditLine = makeLineAuditor(policy);
    run = (lines, first) => Promise.resolve(lines.map((l, i) => auditLine(l, first + i)));
  }

  const digest = crypto.createHash('sha256');
  const seen = new Map(); // call_id -> input_hash
  const stats = { lines_in: 0, blank_lines: 0, verdicts_out: 0, duplicates_skipped: 0, conflicting_duplicates: 0, status: {}, rules: {} };
  const latencies = [];
  const inFlight = [];
  const maxInFlight = Math.max(2, (workers || 1) * 2);

  async function write(line) {
    digest.update(line);
    digest.update('\n');
    if (output && !output.write(`${line}\n`)) await new Promise((r) => output.once('drain', r));
  }

  async function drainOne() {
    const results = await inFlight.shift();
    for (const r of results) {
      latencies.push(r.ns);
      const prev = seen.get(r.callId);
      let json = r.json;
      let status = r.status;
      let rules = r.rules;
      if (prev !== undefined) {
        if (prev === r.hash) { stats.duplicates_skipped += 1; continue; }
        stats.conflicting_duplicates += 1;
        const v = JSON.parse(r.json);
        v.status = 'QUARANTINE';
        v.risk_score = 100;
        v.quarantine_reason = 'duplicate call_id with different content';
        json = JSON.stringify(v);
        status = 'QUARANTINE';
        rules = v.violations.map((x) => x.rule_id);
      } else {
        seen.set(r.callId, r.hash);
      }
      stats.status[status] = (stats.status[status] || 0) + 1;
      for (const id of new Set(rules)) stats.rules[id] = (stats.rules[id] || 0) + 1;
      stats.verdicts_out += 1;
      await write(json);
    }
    if (onProgress) onProgress(stats);
  }

  let chunk = [];
  let firstLineNo = 1;
  let lineNo = 0;
  for await (const line of input) {
    lineNo += 1;
    if (line.trim() === '') { stats.blank_lines += 1; continue; }
    stats.lines_in += 1;
    if (chunk.length === 0) firstLineNo = lineNo;
    chunk.push(line);
    if (chunk.length >= chunkSize) {
      inFlight.push(run(chunk, firstLineNo));
      chunk = [];
      if (inFlight.length >= maxInFlight) await drainOne();
    }
  }
  if (chunk.length) inFlight.push(run(chunk, firstLineNo));
  while (inFlight.length) await drainOne();

  if (output) await new Promise((r) => output.end(r));
  if (pool) await pool.close();

  const wallMs = Number(process.hrtime.bigint() - t0) / 1e6;
  latencies.sort((a, b) => a - b);
  const us = (ns) => Math.round(ns / 10) / 100; // ns -> µs, 2 dp
  return {
    engine_version: ENGINE_VERSION,
    policy_version: policy.policy_version,
    workers,
    ...stats,
    wall_ms: Math.round(wallMs),
    throughput_calls_per_sec: Math.round((stats.lines_in / wallMs) * 1000),
    latency_us: { p50: us(percentile(latencies, 50)), p95: us(percentile(latencies, 95)), p99: us(percentile(latencies, 99)), max: us(latencies[latencies.length - 1] || 0) },
    output_digest: digest.digest('hex'),
  };
}

module.exports = { auditStream, percentile };
