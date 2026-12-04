# What you (Rudra) have to do — step by step

**Hard deadline: Sunday 6 December 2026, 5:00 PM IST.** Any commit after this is disqualified. Aim to finish by **Saturday night** and don't touch the repo on Sunday.

---

## Step 1 — Run it once on your laptop (≈ 10 min)

You need **one** of these:

- **Docker Desktop** (recommended, because it is exactly what the graders run): https://www.docker.com/products/docker-desktop
- **Node.js 22 LTS**: https://nodejs.org

Unzip the folder, open a terminal *inside* `yubi-challenge-voice-safety`, then:

```bash
# Option A - Docker (Windows PowerShell / macOS / Linux)
docker build -t yubi-voice-safety:1.0.0 .
docker run --rm yubi-voice-safety:1.0.0

# Option B - Node 22
npm ci
npm test
npm run e2e
```

You should see `ℹ pass 65` and then `ALL INVARIANTS HOLD`. To see the dashboard:

```bash
npm run e2e      # creates reports/summary.json (skip if you just ran it)
npm start        # open http://localhost:8080
```

(`make run` / `make demo` work on macOS / Linux. Windows has no `make` by default, so use the docker commands above.)

> If `docker build` fails on the `FROM node:22.23.4-alpine3.23` line ("manifest not found"), change that line to `FROM node:22-alpine3.23`, rebuild and tell me. I checked that the tag is listed on Docker Hub, but I couldn't pull it from my sandbox.

## Step 2 — Create the GitHub repo (≈ 5 min)

1. Go to https://github.com/new
2. Repository name: **`yubi-challenge-voice-safety`**. Make it **Public**. Do **not** add a README, .gitignore or licence (the project already has them).
3. Click *Create repository*.

## Step 3 — Push the code (≈ 5 min)

In the project folder:

```bash
git init
git add .
git commit -m "Problem 4: AI voice agent safety auditor"
git branch -M main
git remote add origin https://github.com/Rudragupta23/yubi-challenge-voice-safety.git
git push -u origin main
```

Check on GitHub that you can see `README.md`, `SUBMISSION.md`, `Dockerfile`, `src/` and `tests/` at the top level.
Large generated files (`data/calls.jsonl`, `reports/verdicts.jsonl`, `node_modules/`) are ignored by `.gitignore`, which is correct.

## Step 4 — Fill the commit hash into SUBMISSION.md (≈ 3 min)

A file cannot contain its own commit's hash, so do it in two commits:

```bash
git rev-parse HEAD          # copy this 40-char SHA  (the code-freeze commit)
```

Open `SUBMISSION.md` and replace `<FILL_SHA>` with that SHA. Then:

```bash
git add SUBMISSION.md
git commit -m "docs: record target commit hash"
git push
git rev-parse HEAD          # THIS is the final SHA you send to the coordinator
```

The final commit only changes one line of SUBMISSION.md. If anyone asks: *"SUBMISSION.md records the code-freeze commit; the submitted SHA is the commit right after it, which only adds that hash."*

## Step 5 — Send to your campus coordinator (before Sunday 5:00 PM IST)

```
Subject: Yubi Engineering Campus Challenge – Submission – Rudra Gupta (23BCE10068)

1. Candidate Full Name & College Roll Number: Rudra Gupta, 23BCE10068 (VIT Bhopal)
2. Selected Problem Statement: Problem 4 – AI Voice Agent Safety & Invariant Verification
3. Public GitHub Repository URL: https://github.com/Rudragupta23/yubi-challenge-voice-safety
4. Frozen Target Git Commit SHA: <paste the FINAL 40-char SHA from step 4>

One-command run: `make run` (or `docker build -t yubi-voice-safety:1.0.0 . && docker run --rm yubi-voice-safety:1.0.0`), ~40 s end to end.
```

## Step 6 — After submitting

- **Do not push anything** to `main` after 5:00 PM Sunday.
- Prepare for the live defence (20% of marks): read `docs/DEFENSE_PREP.md`, then read the code in this order:
  `src/core/auditor.js` → `src/core/normalize.js` → `src/detectors/otpRequest.js` → `src/detectors/conversationRules.js` → `src/engine/stream.js` → `src/llm/judge.js` → `tests/invariants/invariants.test.js`.
- Practise the "live change" drills in the defence notes. Panels often ask you to change a rule on the spot.

## Honesty note

The challenge allows AI assistants, but section 8 of `SUBMISSION.md` must be true. It says Claude generated most of the code and that you reviewed and verified it. Run everything yourself, read every file, and add anything you change yourself to the log. The panel will ask about the AI bugs listed there, and they are real bugs found while building this.
