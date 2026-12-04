# Live defence preparation (Technical Defence = 20% of the score)

## 1. The 60-second pitch

> "I built a deterministic, fail-closed compliance auditor for AI voice agents at a lender. Every transcript goes through a schema adapter, an anti-evasion normaliser and 14 policy detectors. It comes out with a masked verdict: PASS, WARN, REVIEW or BLOCK. Policy is versioned JSON, so compliance can change phrases, hours or rate bands without a code deploy. It audits 100k calls (a full day) in about 20 seconds on two cores, at a p99 of about 1.3 ms per call. Nine invariants are proven by tests and re-checked on every 100k run: totality, determinism across worker counts, fail-closed, zero PII in output, monotonic scoring, exactly-once, and so on. On my hand-written held-out set the rules get 0.89 precision and 0.64 recall. I report that honestly, because rules miss paraphrases. That's why there's an optional Gemini judge, which can only escalate, never clear."

## 2. Follow one call through the code

1. `src/engine/stream.js` reads a JSONL line and sends a chunk of 250 lines to a worker (`pool.js`, `worker.js`).
2. `worker.js` calls `JSON.parse`. On failure it produces a QUARANTINE verdict.
3. `src/core/auditor.js` → `audit()` runs `schema.js` → `normalizeCall()`, which maps `role` to `speaker` and so on. No turns ⇒ QUARANTINE.
4. `buildContext()` calls `normalize.js` for each turn. It splits sentences and builds 3 views (plain / text / digits), finds the `identity_verified` turn and any transfers.
5. Each of the 14 detectors runs inside try/catch. A crash produces `SYS_DETECTOR_FAILURE` (high, so REVIEW).
6. `finalize()` rebuilds evidence from the **digits view and masks it** (the single PII choke point), dedupes by (rule, turn), sorts, scores and sets the status.
7. Back in `stream.js`, results are written **in input order**. The `seen` map skips exact duplicates and quarantines conflicting ones, and every line is fed into a sha256 digest.

## 3. Likely questions and answers

**Why rules and not an LLM?**
Determinism, auditability (every finding points at a turn with evidence and a rule id), cost (0.3 ms vs about 1 s and real money per call) and no data leaving the system. Regulators need to know *why* a call was blocked. The LLM is used where it is strong (paraphrases), but only as an escalate-only second opinion.

**How do you stop an LLM from making the system unsafe?**
`mergeReview()` can only raise the status to REVIEW. It is never called on BLOCK, unknown rule ids are dropped, and any error means "unavailable" with the deterministic verdict standing. The transcript is masked before it is sent. Test: `tests/unit/llmJudge.test.js`.

**What does "fail-closed" mean here?**
If we can't fully audit something, it can't PASS. Detector crash ⇒ REVIEW. Malformed turn ⇒ REVIEW. Truncated input ⇒ REVIEW. Unknown speaker label ⇒ audited as the agent. No verification event ⇒ everything counts as pre-verification. Missing start time ⇒ low finding (WARN).

**How do you guarantee determinism with multiple threads?**
The verdict is a pure function of content and policy: no clocks, no randomness, sorted findings. The writer keeps an in-order queue of chunk promises, so output order equals input order. Proof: the sha256 digests from 0 workers and N workers are equal (tested, and checked again in every end-to-end run).

**Why is the synthetic score 100%? Isn't that overfitting?**
Yes, it is in-distribution: I wrote both the generator and the rules. It only proves robustness to obfuscation and correctness on hard negatives. The held-out set (`tests/fixtures/heldout.json`, 36 calls written separately and never tuned on) is the honest number: F1 0.74.

**Walk me through a held-out miss.**
- `ho-02` "read me those six digits we texted you" has no OTP keyword, so only semantics can catch it. That's the LLM judge's job.
- `ho-30` "3.5% per month" on a credit card is a false positive: the rule compares against an annual band. Fix: normalise "per month" × 12 before the band check.
- `ho-05` "We will send you an OTP" is a false positive: "send" was in the request-verb list. Fix: require the customer as the giver, e.g. only count "send" when followed by "me" or "us".

**How does negation work?**
Look back at most 3 tokens before the verb for never / not / don't, and stop at a comma. So "No, please tell me the OTP" is still a request. Negations or "whether"/"if" between the verb and the term also block it ("confirm you did not share your OTP").

**Why Luhn / Verhoeff?**
A random 16-digit number passes Luhn 10% of the time, so checksums cut false positives by about 90% and avoid flagging order ids. Aadhaar uses Verhoeff, which catches all single-digit and transposition errors.

**Why is the risk score monotonic?**
It is a sum over distinct rules of non-negative weights, capped at 100. Adding a finding can only add weight. Status is derived from the maximum severity, which can only go up. The property test inserts a violation into 300 random calls.

**Why worker_threads and not cluster?**
Same process: a shared policy object is cloned once per worker, messages are cheap, and the ordered writer stays in one place. CPU-bound regex work needs real threads; the event loop alone can't parallelise it.

**What breaks at 10×?**
1. The in-memory dedupe map and the single writer: shard by hash(call_id) and use a Redis or RocksDB idempotency store.
2. Regex cost grows with the number of patterns: use an Aho-Corasick automaton.
3. LLM cost: queue, token bucket, and a distilled local classifier first.
4. Real time: consume turns from Kafka and audit per turn so a call can be cut mid-way.

Note that raw throughput is *not* the bottleneck: 1M calls/day is about 12 calls/s on average, and we do about 5,000/s.

**What about Hindi / Hinglish?**
Devanagari digits are mapped, Hinglish abuse words are covered, and the recording pattern matches "call record ho rahi hai". Full Hindi script support would need transliteration (e.g. indic-transliteration) before matching. That's in the limitations.

**Why is 08:00 allowed but 19:00 not?**
The window is a half-open interval [08:00, 19:00), the RBI guidance window. Tested at 07:59, 08:00, 18:59 and 19:00.

**How do you handle timezones?**
A timestamp with an offset is converted to the policy timezone (IST, +330 min). A timestamp *without* an offset is treated as already local, so the result never depends on the server's own timezone. The container also sets TZ=UTC.

## 4. Live-change drills (practise these)

**A. "Change calling hours to 09:00–18:00."**
Edit `config/policy-pack.v1.json` → `calling_hours.start/end`. No code change. Run `npm test`: the boundary test (`tests/unit/callingHours.test.js`) fails, which proves the tests track policy. Update its times.

**B. "Agents must not promise loan approval."**
Add a policy block and reuse the phrase-rule factory:

```json
"approval_promise": { "patterns": ["\\b(guaranteed|100 ?%|sure ?shot) (approval|sanction)\\b", "\\byour loan (is|will be) (approved|sanctioned) for sure\\b"], "negation_window": 3 }
```

```js
// src/detectors/phraseRules.js  (add to the exported array)
make({ id: 'AGT_APPROVAL_PROMISE', severity: 'high', category: 'mis_selling', key: 'approval_promise', useNegation: true, description: 'Agent promised loan approval.' }),
```

Add one positive and one negated test in `tests/unit/detectors.test.js`.

**C. "Make abusive language critical."**
Change `severity` in `phraseRules.js` (or move the severity into the policy pack, a good improvement to mention).

**D. "Add a new product: education_loan 9–13%."**
Add it to `rate_quote.products` in the policy JSON. No code change.

**E. "Customers say 'mujhe call mat karo' (Hindi for don't call me)."**
Add `"\\bcall mat karo\\b"` to `opt_out.hard_patterns`.

**F. "Two identity_verified events?"**
`buildContext()` already uses the *earliest* one (`Math.min`).

**G. "What if a detector hangs?"**
Regexes are linear (no nested quantifiers) and inputs are capped at 20k chars per turn and 2,000 turns per call. The ReDoS test enforces under 2 s on pathological input. In production you'd add a per-chunk timeout in the pool and restart the worker.

## 5. Numbers to remember

- 100k calls in **19.4 s** with 2 workers; **5,160 calls/s**; 1.84× scaling from 1 to 2 workers
- per call: p50 **0.32 ms**, p99 **≈1.3 ms**
- **65 tests**; 9 invariants, 7 of them re-verified on the real 100k output
- held-out: **P 0.889 / R 0.640 / F1 0.744** (36 calls)
- 14 detectors, 1 runtime dependency (Express)

## 6. Limitations (say these before they ask)

- Paraphrase recall (see the held-out set) is the motivation for the LLM tier.
- English and Hinglish only. Rates are assumed annual.
- No audio-level checks (tone, silence, interruptions).
- Dedupe state is per run, not global.
- The calling-hours rule uses a single policy timezone (fine for India). A multi-country deployment would need the customer's timezone in the metadata.
