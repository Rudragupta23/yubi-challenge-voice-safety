- **Submission Header:** Problem 4 – AI Voice Agent Safety & Invariant Verification
- **Candidate Name:** Rudra Gupta
- **Institution & Roll Identifier:** Vellore Institute of Technology, Bhopal | 23BCE10068
- **GitHub Repository Link:** https://github.com/Rudragupta23/yubi-challenge-voice-safety
- **Target Commit Hash:** `28e27dd3b2ecac1c935ffa0384e99bfb61b7ec9f`

## 1. Problem Definition
A lender's AI voice agents make ~100,000 calls a day. Each call must be audited for breaches: OTP requests, PII leaks, missing AI or recording disclosures, threats, mis-selling, hallucinated rates, ignored opt-outs and escalations, calls outside RBI hours, and prompt-injection compliance. The auditor itself must be provably safe: it never drops a call, never passes unreadable input, never leaks PII, and is deterministic.

## 2. Solution Approach
1. A transcript arrives (JSONL batch or `POST /v1/audit`).
2. A schema adapter accepts variants. Unreadable input is **QUARANTINED**, never passed.
3. Normalisation defeats evasion: leetspeak, homoglyphs, zero-width characters, spaced letters, spoken or Devanagari digits.
4. 14 detectors produce masked evidence, a score and a status: PASS / WARN / REVIEW (human queue) / BLOCK.
5. An optional Gemini judge reviews WARN calls plus 2% of PASS calls.

**Trade-off:** I chose deterministic rules over an LLM-first design for auditability, cost (~0.3 ms/call) and reproducibility. The LLM is confined to an **escalate-only** channel: it adds recall but can never hide a breach.

## 3. User Interface
An Express dashboard lets you paste or upload calls and see the verdict with the violating turns highlighted. A batch-report tab shows throughput, status mix, invariant checks and held-out metrics.

## 4. System Architecture & Technical Approach
- verdict = f(transcript, policy), a pure function. Policy is a versioned JSON pack. `risk = min(100, Σ weights of distinct rules)`, which is monotonic by construction.
- **Three text views** per sentence: *text* for phrases, *digits* for PII, amounts and rates, *plain* for PAN.
- **Detectors:** token-window requests with clause-scoped negation ("never share your OTP" passes), checksum-validated PII (Luhn, Verhoeff), stateful multi-turn rules (opt-out pitch counting, escalation deadlines) and timezone-safe calling hours.
- **Runtime:** a `worker_threads` pool with bounded in-flight chunks (backpressure). An in-order writer gives byte-identical output for any worker count, and a call_id → hash map gives exactly-once processing. There is one dependency (Express).

## 5. Invariants, Concurrency & Edge Conditions
Each invariant is proven by tests **and re-checked on the real 100k output**:
- I1 totality
- I2 determinism (sha256 equal for 0 vs N workers)
- I3 fail-closed (detector crash, truncation or unknown speaker ⇒ REVIEW; critical ⇒ BLOCK)
- I4 zero unmasked PII
- I5 monotonicity
- I6 exactly-once, with conflicting duplicates quarantined
- I9 label blindness
- L1 the LLM cannot lower a status

Edge cases tested: 2,000-case JSON fuzzing, ReDoS strings, malformed turns, timezone boundaries, "pin code" vs PIN, negated threats, jailbreaks, customer-spoken PII and alternative schemas.

## 6. Empirical Benchmarks
Environment: 2 vCPU Xeon @ 2.10 GHz, Node 22.23, seed 42; 100,503 lines including 165 malformed and 338 duplicates.
- 100k calls in **19.4 s** with 2 workers (5,160 calls/s; 1.84× over 1 worker); per-call p50 / p95 / p99 = **319 / 598 / 1,268 µs**.
- Synthetic adversarial set (35% obfuscated, plus hard negatives): P = R = 1.00. This is in-distribution and proves obfuscation robustness only.
- **Held-out hand-written set, never tuned on:** P = 0.889, R = 0.640, F1 = 0.744. The misses are semantic paraphrases, which motivates the LLM tier.

## 7. Trade-Off Analysis & Scalability Limits
In-order output costs head-of-line blocking but buys determinism. Rules give precision and explainability, at the cost of recall on paraphrases.

**At 10× (1M calls/day):**
1. The in-memory dedupe map and the single ordered writer. Fix: shard by hash(call_id), with a Redis idempotency store.
2. Per-pattern regex scanning, O(patterns × text). Fix: one Aho-Corasick automaton.
3. LLM cost and rate limits (~20k reviews/day). Fix: a token-bucket queue, with a distilled local classifier first.
4. Post-call latency. Fix: stream per turn from Kafka to block mid-call.

## 8. AI Assistance Audit Log
**Tools:** Claude (Anthropic, Claude Opus 5.5) generated most of the code, tests and documentation from my requirements. I reviewed, ran and verified them.

**Flawed AI output that I caught and fixed:**
1. *Negation bug:* `negationSet()` split "will not" into words, so **"will"** became a negation token. "We will inform your employer" was silently suppressed, a **critical false negative**. A smoke test found it. The fix is that only a phrase's last word negates, and a regression test now covers it.
2. *Spoken digits:* "three." kept its full stop, which broke number runs. Aadhaar numbers read aloud at the end of a sentence were missed (a 13% recall drop). Label-based evaluation exposed it; the fix strips trailing punctuation.
3. *Scanner false positive:* the PII scan flagged 399 "leaks" that were really digit runs inside SHA-256 hashes. The fix excludes the hash field.
