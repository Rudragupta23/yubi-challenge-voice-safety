'use strict';
/**
 * Line auditor + worker-thread entry point.
 * A worker owns one compiled auditor (policy + detectors compiled once), receives a
 * chunk of raw JSONL lines and returns verdict lines + per-call latency.
 * JSON parsing happens here so it is parallelised too.
 */
const { parentPort, workerData } = require('worker_threads');
const { createAuditor } = require('../core/auditor');

/** Returns fn(line, lineNo) -> compact result. Same code is used inline and in workers. */
function makeLineAuditor(policy) {
  const auditor = createAuditor({ policy });
  return function auditLine(line, lineNo) {
    const t0 = process.hrtime.bigint();
    let verdict;
    let parsed;
    let parseError = null;
    try { parsed = JSON.parse(line); } catch (e) { parseError = e; }
    if (parseError) {
      verdict = auditor.audit(undefined, { fallbackId: `line:${lineNo}` });
      verdict.quarantine_reason = `invalid JSON: ${parseError.message.slice(0, 80)}`;
    } else {
      verdict = auditor.audit(parsed, { fallbackId: `line:${lineNo}` });
    }
    const ns = Number(process.hrtime.bigint() - t0);
    return { json: JSON.stringify(verdict), callId: verdict.call_id, hash: verdict.input_hash, status: verdict.status, rules: verdict.violations.map((v) => v.rule_id), ns };
  };
}

module.exports = { makeLineAuditor };

if (parentPort && workerData && workerData.policy) {
  const auditLine = makeLineAuditor(workerData.policy);
  parentPort.on('message', (task) => {
    const results = task.lines.map((l, i) => auditLine(l, task.firstLineNo + i));
    parentPort.postMessage({ id: task.id, results });
  });
}
