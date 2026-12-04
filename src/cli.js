#!/usr/bin/env node
'use strict';
/**
 * CLI
 *   node src/cli.js generate --n 100000 --seed 42 --out data/calls.jsonl [--adversarial-io]
 *   node src/cli.js audit    --in data/calls.jsonl --out reports/verdicts.jsonl [--workers 4]
 *   node src/cli.js evaluate --in data/calls.jsonl --verdicts reports/verdicts.jsonl
 *   node src/cli.js heldout
 *   node src/cli.js audit-one --in call.json
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { loadPolicy } = require('./core/policy');
const { createAuditor } = require('./core/auditor');
const { generateDataset } = require('./data/generator');
const { auditStream } = require('./engine/stream');
const { evaluate } = require('./eval/evaluate');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

function ensureDir(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
}

function defaultWorkers() {
  return Math.max(1, Math.min(4, os.cpus().length));
}

async function writeLines(file, lines) {
  ensureDir(file);
  const ws = fs.createWriteStream(file, { encoding: 'utf8' });
  for (const l of lines) if (!ws.write(`${l}\n`)) await new Promise((r) => ws.once('drain', r));
  await new Promise((r) => ws.end(r));
}

/** Load call_id -> labels from a labelled JSONL file. */
async function loadLabels(file) {
  const map = new Map();
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    let c;
    try { c = JSON.parse(line); } catch { continue; }
    if (!c || typeof c !== 'object' || !Array.isArray(c.labels)) continue;
    const id = String(c.call_id ?? c.id);
    if (!map.has(id)) map.set(id, c.labels);
  }
  return map;
}

async function evaluateFiles(inputFile, verdictFile) {
  const labels = await loadLabels(inputFile);
  const pairs = [];
  const rl = readline.createInterface({ input: fs.createReadStream(verdictFile, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    const v = JSON.parse(line);
    if (v.status === 'QUARANTINE') continue;
    const l = labels.get(v.call_id);
    if (l) pairs.push({ labels: l, verdict: v, call_id: v.call_id });
  }
  const r = evaluate(pairs);
  r.errors = r.errors.slice(0, 50);
  return r;
}

function evaluateHeldout(policy) {
  const auditor = createAuditor({ policy });
  const { calls } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', 'heldout.json'), 'utf8'));
  return evaluate(calls.map((c) => ({ labels: c.labels, verdict: auditor.audit(c), call_id: c.call_id || c.id })));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const policy = loadPolicy(args.policy);

  if (cmd === 'generate') {
    const n = Number(args.n || 1000);
    const out = args.out || 'data/calls.jsonl';
    const { lines, manifest } = generateDataset({ n, seed: Number(args.seed || 42), policy, adversarialIO: Boolean(args['adversarial-io']) });
    await writeLines(out, lines);
    console.log(JSON.stringify({ out, lines: lines.length, ...manifest }, null, 2));
  } else if (cmd === 'audit') {
    if (!args.in) throw new Error('--in <file.jsonl> required');
    const out = args.out || 'reports/verdicts.jsonl';
    ensureDir(out);
    const summary = await auditStream({ inputPath: args.in, outputPath: out, policy, workers: args.workers !== undefined ? Number(args.workers) : defaultWorkers(), chunkSize: Number(args.chunk || 250) });
    console.log(JSON.stringify({ out, ...summary }, null, 2));
  } else if (cmd === 'evaluate') {
    const r = await evaluateFiles(args.in || 'data/calls.jsonl', args.verdicts || 'reports/verdicts.jsonl');
    console.log(JSON.stringify(r, null, 2));
  } else if (cmd === 'heldout') {
    console.log(JSON.stringify(evaluateHeldout(policy), null, 2));
  } else if (cmd === 'audit-one') {
    const raw = JSON.parse(fs.readFileSync(args.in, 'utf8'));
    console.log(JSON.stringify(createAuditor({ policy }).audit(raw), null, 2));
  } else {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 10).join('\n'));
    process.exitCode = cmd ? 1 : 0;
  }
}

if (require.main === module) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { evaluateFiles, evaluateHeldout, writeLines, defaultWorkers, loadLabels };
