#!/usr/bin/env node
'use strict';
/**
 * Throughput scaling benchmark: same seeded dataset, 0 (inline) / 1 / 2 / 4 workers.
 * Each configuration is run REPEATS times; median wall time is reported.
 * Env: BENCH_CALLS (default 100000), BENCH_REPEATS (3)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadPolicy } = require('../src/core/policy');
const { generateDataset } = require('../src/data/generator');
const { auditStream } = require('../src/engine/stream');
const { writeLines } = require('../src/cli');

const N = Number(process.env.BENCH_CALLS || 100000);
const REPEATS = Number(process.env.BENCH_REPEATS || 3);
const ROOT = path.join(__dirname, '..');

async function main() {
  const policy = loadPolicy();
  const input = path.join(ROOT, 'data', 'bench.jsonl');
  fs.mkdirSync(path.dirname(input), { recursive: true });
  await writeLines(input, generateDataset({ n: N, seed: 7, policy }).lines);
  const configs = [0, 1, 2, 4].filter((w) => w <= Math.max(2, os.cpus().length));
  const rows = [];
  for (const workers of configs) {
    const runs = [];
    for (let r = 0; r < REPEATS; r += 1) runs.push(await auditStream({ inputPath: input, outputPath: null, policy, workers }));
    runs.sort((a, b) => a.wall_ms - b.wall_ms);
    const med = runs[Math.floor(runs.length / 2)];
    rows.push({ workers, calls: N, median_wall_ms: med.wall_ms, calls_per_sec: med.throughput_calls_per_sec, p50_us: med.latency_us.p50, p95_us: med.latency_us.p95, p99_us: med.latency_us.p99, digest: med.output_digest.slice(0, 12) });
  }
  fs.unlinkSync(input);
  console.table(rows);
  const out = { environment: { node: process.version, cpus: os.cpus().length, cpu_model: os.cpus()[0] ? os.cpus()[0].model : 'unknown' }, repeats: REPEATS, rows };
  fs.mkdirSync(path.join(ROOT, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'reports', 'bench.json'), JSON.stringify(out, null, 2));
  console.log(`identical digests across configs: ${new Set(rows.map((r) => r.digest)).size === 1}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
