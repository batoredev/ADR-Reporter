# Plan: production cutover of the report assistant, ready on the sponsor's yes

Reviewed by /plan-ceo-review on 2026-12-01. Branch: `claude/compassionate-wright-7bah72`.
Governing decision: `docs/memos/sponsor-pilot-session.md` (approved; decision `d63209aa`). Nothing here starts before
the head of department names a dated pilot with at least 3 residents. This plan makes that day a checklist.

## The plan under review (as it stands in the repo)

1. Rent one GPU machine; run `deploy/model-server` (Ollama with vision, structurer and chat models, the pack-date
   helper, a Caddy gateway that requires the access key and passes only reading requests).
2. Point Supabase secrets at it (`OLLAMA_BASE_URL`, `OLLAMA_API_KEY`, `OLLAMA_MODEL`, `OLLAMA_TEXT_MODEL`,
   `OLLAMA_CHAT_MODEL`, `PACK_DETECTOR_URL`, timeouts) and redeploy the Edge Function by pasting
   `supabase/functions/api/index.ts`.
3. The hosted database gets whatever schema the current API needs.

## Pre-review system audit

- HEAD `5f81769`, up to date with origin. No stashes. No TODOS.md. Last 30 days hot files: `two-step.ts` (19),
  `AI_IMPLEMENTATION.md` (18), `report-chat.ts` (12), `provider.ts` (9).
- No PR; this branch is the default branch. A parallel local session also pushes here.
- Prior learnings: none. Design doc: none; the approved memo governs scope.

### Premise table

| Premise | Claim | Receipt | Verdict |
|---|---|---|---|
| P1 | The hosted DB lacks `LearningExample` | `supabase/migrations/` stops at `008`; Prisma has `202611260001_learning_examples` | verified |
| P2 | Approve and return write `LearningExample` unconditionally | `src/server/workflow/learning.ts:294-298`, called at `review.ts:314,357` | verified |
| P3 | Submit writes it only when a two-step reading exists | `learning.ts:160-174` returns 0 with no learning data | verified |
| P4 | The deploy guide pins the 2B reader and a 130 s timeout | `deploy/model-server/README.md` section 5 | verified |
| P5 | The tested reader is the 8B; 2B is the pilot choice per the memo | `docs/AI_IMPLEMENTATION.md` vision table; memo | verified |
| P6 | The deploy guide ships an older detector run than the one tested | README `20261127-125942`; `docs/LOCAL_TESTING.md:33` uses `20261128-195650` | verified |
| P7 | `AI_PROVIDER=auto` falls back to Gemini when Ollama fails | `src/server/ai/provider.ts:15` order `ollama, gemini, anthropic`; README sets `auto` | verified |
| P8 | One reading must finish in 140 s on the Edge Function | `provider.ts:165-178` | verified |
| P9 | The worker runs 3 readings at once; the browser also runs reads in parallel | `chat-documents.ts:354-363`; `chat-view.tsx` parallel `chatProcess` | verified |
| P10 | `/health` says nothing about the model server | `src/server/api/routes.ts:81` static reply | verified |
| P11 | An L4 costs about Rs 26-32k a month running continuously | CloudPe, ZenoCloud listings (web, 2026) | external, unverified by quote |
| P12 | Free Supabase plan: 150 s wall clock; paid: 400 s | Supabase limits docs | external |
| P13 | 8B reads in seconds on a GPU that holds it | `AI_IMPLEMENTATION.md` says so; never measured | **unverified** |

unverified=2 (P11, P13)

### Reality rows

```
REALITY: premise-table pass 13 premises, unverified=2 (P11 price, P13 server speed) docs/AI_IMPLEMENTATION.md:294
REALITY: already-done pass no 009 migration or README fix since 25 Nov; last kit commit 22c4308 deploy/model-server/README.md:1
REALITY: surface-check finding README copies detector run 20261127-125942, tested run is 20261128-195650 docs/LOCAL_TESTING.md:33
REALITY: binding-decisions pass memo (decision d63209aa, commit 5f81769): no cutover before the pilot yes; this plan is prepared, not executed docs/memos/sponsor-pilot-session.md:1
REALITY: numbers finding server-GPU reading time never measured [re-measure before gate] docs/AI_IMPLEMENTATION.md:294
REALITY: deferred-asks pass no linked issue docs/memos/sponsor-pilot-session.md:1
REALITY: pr-count pass no ship-policy; direct pushes to the default branch, one wave, latest commit 5f81769
```

## Step 0

### 0A. Premise challenge

- **Real problem:** the day the sponsor says yes, residents must be able to photograph a prescription on the hosted
  site and get filled fields in about 30 s, with photos going only to an approved server. Today the hosted site
  reads through Ollama Cloud/Gemini accounts that ran out of credit, and the trained reader exists only on the laptop.
- **Doing nothing:** after the yes you would deploy from a guide that names the wrong model, the wrong detector run
  and a fallback that sends patient photos to Google. The first reviewer approval then fails on the missing table.
- **Proxy or direct:** the plan solves it directly, but only if it is checked against measured server speed (P13).

### 0B. Existing code leverage

| Sub-problem | Existing code |
|---|---|
| Serve models with auth and an endpoint allowlist | `deploy/model-server` (compose, Caddyfile, helper image) |
| Two-step reading, double read, detector close-up | `src/server/ai/two-step.ts` |
| Time budget on the Edge Function | `readingBudgetMs` in `provider.ts` |
| Leased jobs, retries, backoff | `chat-documents.ts` (`MAX_READ_ATTEMPTS = 5`) |
| Speed and accuracy measurement | `npm run ai:evaluate-pack-dates`, `ai:evaluate-chat`, `ai:evaluate-chat-answers` |
| Schema | Prisma migration `202611260001_learning_examples`; the SQL-editor pattern of `007`/`008` |

Nothing needs rebuilding. The work is config, one SQL file, docs, and a readiness signal.

### 0C. Dream state

```
  CURRENT STATE                    THIS PLAN                          12-MONTH IDEAL
  Hosted site reads through   ->   Hosted site reads on one      ->   Readers at several departments,
  out-of-credit cloud accounts;    approved GPU server, measured      photo-to-fields under 30 s,
  trained reader laptop-only;      under 30 s per photo, no           corrections from approved reports
  missing table breaks approve     silent fallback, approve works,    retrain the structurer monthly,
                                   one-step rollback                  institution-approved consent
```

## Decision ledger

| ID and owner | Contract and evidence | Current | Proposed | Status | Exact approval and scope |
|---|---|---|---|---|---|
| R0 scope (user) | Cutover waits for the pilot yes | memo approved | - | approved | D12 approve memo; D14 "Review production as ready-on-yes" |
| R1 mode (user) | 0E mode selection | none | HOLD SCOPE | unresolved | - |
| R2 reader on the server (user) | Edge limit 140 s per reading (`provider.ts:165`); 2B 6-39 s, 8B 1-7 min on laptop | README says 2B, untested refusal line | 2B `qwen3-vl:2b-instruct`, `OLLAMA_AGREEMENT_LOW=0.7`, no server timing run | approved (shortcut 7/10) | D17 "B: Ship 2B, skip measuring"; decision `8a025c69`; upgrade when a hosted reading exceeds 100 s, a job reaches attempt 3, or batch misses hurt the pilot |

R1 resolved: D16 "HOLD SCOPE (recommended)". Mode: HOLD SCOPE.

### 0G. HOLD checks

- Complexity: about 8 files [estimated], no new services or classes. Within the limit.
- Minimum changes: (1) `supabase/migrations/009_learning_examples.sql` plus its Prisma history row; (2) correct
  `deploy/model-server/README.md`; (3) Ollama parallelism in `docker-compose.yml`; (4) a reader readiness signal;
  (5) cutover and rollback steps in `docs/CHATBOT_SETUP.md`; (6) tests and the rebuilt `supabase/functions/api/index.ts`.
- Deferrable without blocking the goal: none; each prevents a day-one failure.

### 0I. Temporal interrogation (effort: human ~1.5 days / CC ~1.5 h, plus the user's dashboard steps)

```
  HOUR 1 (foundations):   which reader (settled: 2B, R2), which secrets change, the 009 SQL, run order
  HOUR 2-3 (core):        Ollama parallelism vs the 140 s budget; AI_PROVIDER=ollama; LEARN_FROM_REPORTS=off
  HOUR 4-5 (integration): Caddy token, detector run id, cold model load after 24 h idle, health readiness
  HOUR 6+ (polish/tests): migration test, post-deploy smoke with one fictional photo, rollback rehearsal
```

Feasibility blocker resolved: R2 (D17). Remaining choices are reviewed per section below.

## Decision ledger after the review sections and the second review

| ID and owner | Contract and evidence | Current | Approved | Status | Exact approval and scope |
|---|---|---|---|---|---|
| R3 schema (S1, reopened) | Approve/return write `LearningExample` (`learning.ts:294`, `review.ts:314,357`); no SQL past `008`; `007:153-155` enables RLS on new tables | table absent on hosted DB | `scripts/prepare-chatbot-deploy.mjs` generates `supabase/migrations/009_learning_examples.sql` from `prisma/migrations/202611260001_learning_examples` (rerunnable, Prisma history row with checksum) and adds `ALTER TABLE "LearningExample" ENABLE ROW LEVEL SECURITY`; unit test: 009 contains the Prisma DDL and the RLS line | approved | D18 A, reopened by second review #5, then D25 "A: Generated 009 + RLS + runnable test" |
| R4 load (S1, reopened) | Each chat tab sends 3 reads (`chat-view.tsx:96`); cron every minute with 145 s timeout (`008:29`) so runs overlap; worker 3 per run (`chat-documents.ts:354`); a pack photo is about 9 model calls | no limit across callers; README says 12-16 GB | the claim query (`chat-documents.ts:281-286`) refuses new work while N jobs are RUNNING (env setting, default 2, clamp 1-6); `OLLAMA_NUM_PARALLEL` = N in compose; README minimum GPU L4 24 GB; cutover check: 3 browser tabs, 6 pack photos, every reading under 140 s | approved | D19 A, reopened by second review #1/#2, then D23 "A: Global cap + 24 GB GPU" |
| R5 readiness (S2/S8) | `/health` static (`routes.ts:81`); helper failures swallowed (`two-step.ts:1002`) | no signal | `/health` adds `reader: ok/unreachable/unauthorised` and `helper: ok/down` (3 s timeout; never URL or token) and answers **503** when either is not ok; free uptime monitor every 5 min emails the owner; 4-line runbook per state; unit test per state | approved (corrected) | D20 A. Corrections from second review #9 (factual, no behaviour change): 503 so a monitor can see it; the 60 s cache claim dropped (Edge isolates do not share memory) |
| R6 key error (S2, reopened) | Single provider is tried even while cooling (`provider.ts:206`); the queue retries 5x and replaces the message (`chat-documents.ts:330-345`) | 5 retries over about 4 min, generic text | two-step maps 401/403 to the `ollama.ts:117` key-error wording; the worker marks such a job FAILED at once with "The reading service refused the access key"; unit test with a fake 401 | approved | D21 A, reopened by second review #4, then D24 "A: Queue fails fast on key errors" |
| R7 runbook (S9) | Manual dashboard deploys; 009 must precede the API | order and rollback unwritten | numbered cutover and rollback checklist in `docs/CHATBOT_SETUP.md`: institution approval of the GPU server **and** the Supabase project storing photos (premise 4, second review #7), 009 SQL, secrets, paste API from tag, checks; rollback `AI_PROVIDER=none` (queued jobs then fail after 5 tries and residents re-upload or type the details, second review #10) | approved (corrected) | D22 A; corrections are premise 4 (D10) and factual |
| R8 config (S1/S3) | Premise 4 (D10); README `AI_PROVIDER=auto`; `LEARN_FROM_REPORTS` on unless `off`; README detector run `20261127-125942` vs tested `20261128-195650` | wrong values in README | README and checklist set `AI_PROVIDER=ollama`, `LEARN_FROM_REPORTS=off`, `OLLAMA_MODEL=qwen3-vl:2b-instruct`, `OLLAMA_AGREEMENT_LOW=0.7`, detector run `20261128-195650` | approved | D10 premise 4; D17 (R2); detector run is a factual correction |
| R10 money (second review #6) | Memo records "no budget"; L4 about Rs 26-32k a month always on [external, unverified] | go signal has no payer | memo go signal adds a named payer; R7 adds a start/stop schedule so the GPU runs only in pilot hours | approved | D27 "A: Payer in the yes + pilot-hours GPU"; memo updated |
| R11 version (second review #8) | A parallel session pushes to this branch; the pasted bundle is generated | any commit may be pasted | `npm run build:api` stamps the commit into the bundle; `/health` shows it; checklist pastes the bundle from tag `pilot-1`, created after the cutover changes pass tests | approved | D28 "A: Tag + version in /health" |
| R12 speed gate (second review #3) | 0A goal about 30 s per photo; memo premise 2; checks passed at 140 s only | no hosted timing | after the secrets switch, time 10 fictional photos (5 prescriptions, 5 packs) upload-to-fields on the hosted site; go live only if median is 30 s or less and slowest under 100 s, else follow R2's upgrade path first | approved | D26 "A: Cutover timing gate" |

R2 note (factual, second review #10): R2's upgrade path to the 8B reader on a paid Supabase plan (400 s) also needs
`EDGE_LIMIT_MS` (`provider.ts:166`) raised; today it is fixed at 140 s.

Approval readiness: PASS. Checked R0 (D12, D14), R1 (D16), R2 (D17), R3 (D25), R4 (D23), R5 (D20 plus factual
corrections), R6 (D24), R7 (D22 plus premise 4 and factual corrections), R8 (D10, D17, factual), R10 (D27), R11 (D28),
R12 (D26). Nothing declined, deferred or unanswered sits in accepted work.

## Section findings

- **S1 Architecture:** R3 CRITICAL GAP (fixed by R3); R4 load undercounted (fixed by R4); Gemini fallback (R8); one GPU is a single point of failure, accepted by premise 4.
- **S2 Errors:** a 401 is retried like a blip (R6); the operator never hears of helper or server failures (R5).
- **S3 Security:** the fallback and the learning default are fixed by R8; RLS on the new table (R3); institution approval of both the GPU server and Supabase is a cutover gate you own (R7).
- **S4 Data flow:** no unhandled edge cases: idempotent uploads, leases with `SKIP LOCKED`, cold load.
- **S5 Quality:** no issues found.
- **S6 Tests:** R3, R4 (check), R5, R6 and R12 (gate). Existing tests cover the rest: `ai-provider.test.ts:45` (provider lists), `learning.test.ts:213` (learning off), `ai-workflow.test.ts:242` (AI off).
- **S7 Performance:** R2, R4 and R12.
- **S8 Observability:** R5.
- **S9 Deployment:** R7 and R11.
- **S10 Trajectory:** reversibility 4/5. Debt: the 2B shortcut (`8a025c69`) and the fixed `EDGE_LIMIT_MS`.
- **S11 Design:** SKIPPED (no UI scope).

## NOT in scope

- **Deferred:** none.
- **Rejected:**
  - A one-hour L4 timing run of 2B and 8B before renting. D17 chose B; R12 measures on the rented server instead.
  - Production stack before the pilot yes. Memo, D11.
  - Reading the paper forms. Memo, D11.

## What already exists

| Existing piece | Reused for |
|---|---|
| `deploy/model-server` (compose, gateway, helper image) | Serving the reader on the GPU server |
| `two-step.ts` (two-step reader, double read, detector) | Reading |
| `readingBudgetMs` | The 140 s budget per reading |
| Leased jobs and backoff (`chat-documents.ts`) | The queue; R4 adds the global cap to its claim query |
| `scripts/prepare-chatbot-deploy.mjs` | Generating 009 |
| Benchmark scripts | R12 and the R2 upgrade path |

## Dream state delta

After this plan, one approved GPU server reads for one department, with these controls:
- speed measured against the 30 s goal before residents start;
- an alert when the reader is down;
- a known code version;
- rollback in one step;
- learning switched off until consent is signed off.

Still ahead for the 12-month ideal:
- several departments;
- retraining from approved reports once consent exists;
- the 8B reader if the pilot needs better batch reading.

## Error & Rescue Registry

```
  CODEPATH                         | FAILURE                         | ERROR                              | RESCUE (after plan)                         | USER SEES
  ---------------------------------|---------------------------------|------------------------------------|---------------------------------------------|------------------------------
  two-step postChat                | server down / DNS               | AiError "Could not reach Ollama."  | lease, backoff, 5 attempts; R5 alert (503)  | reading, then retry button
  two-step postChat                | wrong access token (401/403)    | AiError key-error wording (R6)     | job FAILED at once (R6); R5 "unauthorised"  | "refused the access key"
  two-step postChat                | model not pulled (404)          | AiError "model ... not found"      | retries; R7 check catches before go-live    | failed with reason
  two-step postChat                | queue wait past budget          | AiError "took too long"            | R4 global cap keeps runs <= N               | reading (queued), then fields
  two-step postChat                | OOM / stream error              | AiError "stopped with an error"    | retries; R4 GPU sizing; R5 alert            | failed after retries
  readDateBlock                    | helper down / 401 / bad JSON    | swallowed -> null                  | whole-photo reading stands; R5 "helper down"| fields, batch/expiry may be blank
  setLearningStatus                | table missing                   | Prisma P2021                       | R3 migration before API (R7 order)          | approve works
  claim query (R4)                 | cap reached                     | none (no claim)                    | job waits for next worker or tab            | reading
  /health readiness (R5)           | GPU slow to answer              | timeout 3 s                        | reports unreachable, 503                    | (operator) email
```

## Failure Modes Registry

```
  CODEPATH            | FAILURE MODE                 | RESCUED? | TEST?            | USER SEES?            | LOGGED?
  --------------------|------------------------------|----------|------------------|-----------------------|--------
  setLearningStatus   | table missing on hosted DB   | Y (R3)   | Y (R3 unit)      | approve works         | Y
  claim query         | 9-18 concurrent claims       | Y (R4)   | Y (R4 check)     | reading, then fields  | Y
  two-step 401        | token mismatch               | Y (R6)   | Y (R6 unit)      | clear reason          | Y
  GPU server down     | unreachable                  | Y        | Y (R5 unit)      | retry; operator email | Y
  helper down         | close-up skipped             | Y        | Y (R5 unit)      | weaker batch/expiry   | Y (R5)
  slow hosted reading | median over 30 s             | Y (R12)  | Y (R12 gate)     | not live until fixed  | Y
  wrong bundle pasted | unreviewed code live         | Y (R11)  | Y (/health commit)| -                    | Y
  Gemini egress       | fallback sends photos        | Y (R8)   | Y (ai-provider)  | -                     | -
```

There are 0 CRITICAL GAPS after the plan. Before it there was 1: setLearningStatus with no table.

## Diagrams

**1. System architecture (after the plan)**

```
  Browser (Cloudflare Pages) --- 3 reads per tab ---+
                                                    v
  Supabase Edge "api" (tag pilot-1, /health: commit, reader, helper; 503 if not ok)
     | claim query: at most N RUNNING (R4)     ^ pg_cron every minute
     v                                         |
  Hosted Postgres (+ LearningExample, RLS, 009) |
     | HTTPS + bearer token                     |
     v                                          |
  GPU server L4 24 GB (pilot hours only, R10)  |
     Caddy -> Ollama (2B reader, structurer, chat; NUM_PARALLEL = N)
           -> helper /detector
  Gemini: never (AI_PROVIDER=ollama)     Uptime monitor -> /health every 5 min -> email
```

**2. Data flow of one reading, with shadow paths**

```
  photo -> upload (idempotent) -> job QUEUED -> claim (cap N) -> two-step read (140 s) -> fields -> confirmation
            | dup: same file       | cap reached: wait   | timeout/5xx: backoff, retry (5)
            | empty/oversize: 4xx  | lease expiry: reclaim| 401/403: FAILED now (R6)
                                                          | double-read < 0.7: refused, retake asked
```

**3. Job state machine**

```
  QUEUED --claim (cap N)--> RUNNING --ok--> SUCCEEDED
     ^                        |  error, attempts < 5 --> QUEUED (backoff)
     |                        |  error, attempts = 5 --> FAILED
     |                        |  key error (R6)      --> FAILED (immediately)
     +--- lease expired ------+                     FAILED --retry button--> QUEUED
  Invalid: SUCCEEDED -> RUNNING (prevented: claim selects QUEUED or expired RUNNING only)
```

**4. Error flow**

```
  Ollama/Caddy error -> AiError(message) -> worker catch -> key error? FAILED : (attempts<5 ? QUEUED : FAILED)
                                                       -> /health probe sees same state -> 503 -> monitor email
```

**5. Deployment sequence**

```
  1 institution approves GPU server + Supabase   2 GPU up (24 GB), models pulled, gateway checks (README s.4)
  3 run 009 SQL                                  4 secrets: AI_PROVIDER=ollama, LEARN_FROM_REPORTS=off, 2B, 0.7, N
  5 paste bundle from tag pilot-1                6 /health: commit = pilot-1, reader ok, helper ok
  7 one fictional photo                          8 R4 load check (3 tabs, 6 packs)
  9 R12 timing gate (median <= 30 s, max < 100 s) 10 uptime monitor on; start/stop schedule on
```

**6. Rollback**

```
  problem seen -> set AI_PROVIDER=none (about 1 min) -> reading off, form still works
             -> queued jobs fail after 5 tries; tell residents to re-upload later or type details
             -> fix (token, model, GPU) -> restore AI_PROVIDER=ollama -> /health ok -> one fictional photo
  bad code -> paste the previous tag's bundle -> /health commit matches
```

## Stale Diagram Audit

- **Stale:** the mermaid flowchart in `docs/AI_IMPLEMENTATION.md` ("Ollama Cloud, then Gemini, then Claude"). It does not describe the production configuration (self-hosted reader, no fallback). T9 fixes it.
- **No diagrams:** `deploy/model-server/README.md` and `docs/CHATBOT_SETUP.md`.

## Implementation Tasks

These come from this review's findings. Run them with Claude Code or Codex and tick each as it ships. They start only after the sponsor's yes, except T1-T8, which can be prepared and tested beforehand.

- [ ] **T1 (P1, human: ~2h / CC: ~15min)** — Schema: generate 009 with RLS.
  - Surfaced by: S1 R3, D25.
  - Files: `scripts/prepare-chatbot-deploy.mjs`, `supabase/migrations/009_learning_examples.sql`, `tests/unit/` (new test).
  - Verify: `npx vitest run` on the new test; 009 contains the Prisma DDL and the RLS line.
- [ ] **T2 (P1, human: ~3h / CC: ~20min)** — Queue: global running cap.
  - Surfaced by: S1 R4, D23.
  - Files: `src/server/workflow/chat-documents.ts`, `deploy/model-server/docker-compose.yml`, `deploy/model-server/README.md`.
  - Verify: an integration test where 4 workers claim with cap 2 and only 2 run; then the R4 cutover check.
- [ ] **T3 (P1, human: ~3h / CC: ~20min)** — Health: reader and helper readiness with 503.
  - Surfaced by: S2/S8 R5, D20.
  - Files: `src/server/api/routes.ts`, `src/server/ai/` (readiness helper), `tests/unit/`.
  - Verify: a unit test per state (ok, unreachable, unauthorised, helper down) against a fake server.
- [ ] **T4 (P1, human: ~1h / CC: ~10min)** — Reader: key errors fail the job at once.
  - Surfaced by: S2 R6, D24.
  - Files: `src/server/ai/two-step.ts`, `src/server/workflow/chat-documents.ts`, `tests/unit/two-step.test.ts`.
  - Verify: a fake 401 gives FAILED after one attempt with the access-key message.
- [ ] **T5 (P1, human: ~1h / CC: ~10min)** — Bundle: commit stamp, shown in /health.
  - Surfaced by: second review #8, R11, D28.
  - Files: the `build:api` script, `src/server/api/routes.ts`.
  - Verify: after `npm run build:api`, `/health` locally shows the HEAD short sha.
- [ ] **T6 (P1, human: ~1h / CC: ~10min)** — Docs: correct the deploy guide.
  - Surfaced by: R8, R4, R10, P6.
  - Files: `deploy/model-server/README.md`.
  - Verify: the README names 2B with 0.7, detector run `20261128-195650`, L4 24 GB, `AI_PROVIDER=ollama`, `LEARN_FROM_REPORTS=off`, the GPU start/stop schedule, and `OLLAMA_TIMEOUT_MS` within 140 s.
- [ ] **T7 (P1, human: ~1h / CC: ~10min)** — Docs: cutover, timing gate and rollback checklist.
  - Surfaced by: R7, R12, R10, R11.
  - Files: `docs/CHATBOT_SETUP.md`.
  - Verify: the steps follow deployment diagram 5 and rollback diagram 6 in order.
- [ ] **T8 (P1, human: ~30min / CC: ~5min)** — Release: rebuild, test, tag `pilot-1`.
  - Surfaced by: R11.
  - Files: `supabase/functions/api/index.ts`.
  - Verify: `npm test`, `npm run lint`, `npm run build:api` pass, then `git tag pilot-1`.
- [ ] **T9 (P2, human: ~20min / CC: ~5min)** — Docs: production diagram in the AI record.
  - Surfaced by: Stale Diagram Audit.
  - Files: `docs/AI_IMPLEMENTATION.md`.
  - Verify: the diagram shows the self-hosted reader with no fallback.

## Reality rows

```
REALITY: premise-table pass 13 premises, unverified=2 (P11 price, P13 server speed; P13 now measured by R12 on the day) docs/AI_IMPLEMENTATION.md:294
REALITY: already-done pass no 009 migration or README fix since 25 Nov; last kit commit 22c4308 deploy/model-server/README.md:1
REALITY: surface-check finding README copies detector run 20261127-125942, tested run is 20261128-195650 docs/LOCAL_TESTING.md:33
REALITY: binding-decisions pass memo (decision d63209aa, commit 5f81769): no cutover before the pilot yes; this plan is prepared, not executed docs/memos/sponsor-pilot-session.md:1
REALITY: numbers finding server-GPU reading time never measured [re-measure before gate] docs/AI_IMPLEMENTATION.md:294
REALITY: deferred-asks pass no linked issue docs/memos/sponsor-pilot-session.md:1
REALITY: pr-count pass no ship-policy; direct pushes to the default branch, one wave, latest commit 4f2a9ba
PLAN_REALITY: phase=ceo rows=7/7 missing=none unverified=2 verdict=complete
```

## Completion Summary

```
  +====================================================================+
  |            MEGA PLAN REVIEW — COMPLETION SUMMARY                   |
  +====================================================================+
  | Mode selected        | HOLD SCOPE                                  |
  | System Audit         | no 009 SQL; README: 2B, old detector, auto  |
  |                      | fallback; /health static; load undercounted |
  | Step 0               | HOLD; memo governs; R2 2B without timing run|
  | Section 1  (Arch)    | 3 issues found (R3, R4, fallback)           |
  | Section 2  (Errors)  | 9 error paths mapped, 2 GAPS (R5, R6)       |
  | Section 3  (Security)| 4 issues found, 2 High severity             |
  | Section 4  (Data/UX) | 5 edge cases mapped, 0 unhandled            |
  | Section 5  (Quality) | 0 issues found                              |
  | Section 6  (Tests)   | Diagram produced, 0 gaps after remedies     |
  | Section 7  (Perf)    | 2 issues found (R4, R12)                    |
  | Section 8  (Observ)  | 1 gap found (R5)                            |
  | Section 9  (Deploy)  | 3 risks flagged (order, version, rollback)  |
  | Section 10 (Future)  | Reversibility: 4/5, debt items: 2           |
  | Section 11 (Design)  | SKIPPED (no UI scope)                       |
  +--------------------------------------------------------------------+
  | NOT in scope         | written (3 items)                           |
  | What already exists  | written                                     |
  | Dream state delta    | written                                     |
  | Error/rescue registry| 9 rows, 0 CRITICAL GAPS                     |
  | Failure modes        | 8 total, 0 CRITICAL GAPS                    |
  | TODOS.md updates     | 0 items proposed                            |
  | Scope proposals      | 0 proposed, 0 accepted (HOLD)               |
  | CEO plan             | skipped by mode                             |
  | Outside voice        | codex not installed; Claude subagent        |
  |                      | completed (in-host, not outside coverage)   |
  | Lake Score           | 8/9 recommendations chose complete option   |
  | Diagrams produced    | 6 (arch, data flow, state, error, deploy,   |
  |                      | rollback)                                   |
  | Stale diagrams found | 1                                           |
  | Unresolved decisions | 0                                           |
  | Reality rows         | 7/7 rows (PLAN_REALITY complete), 2 unverif.|
  +====================================================================+
```

### Unresolved Decisions

None.

## Eng review (2026-12-01)

Target: this plan (named in the handoff). Report file: this file. Scope Challenge: **scope accepted as-is**; 8+ files,
so the structure question ran: D3 "Original arrangement" (new `src/server/ai/readiness.ts`, new test files).
Prior learnings applied: `prisma-sql-migration-drift`, `chat-read-concurrency`.

### Eng decision ledger

| ID | Finding | Approved remedy | Answer |
|---|---|---|---|
| E1 | [CRITICAL] (8/10) `chat-documents.ts:281-286`: a count-then-claim cap races under READ COMMITTED; expired RUNNING jobs would hold slots | `pg_advisory_xact_lock` at the start of the claim transaction; count only RUNNING with `leaseUntil >= now`; integration test: 6 concurrent claimers, cap 2, exactly 2 run | D4 A |
| E2 | [CRITICAL] (8/10) `chat-view.tsx:86-104`: when capped, `{processed:false}` -> refresh -> same due jobs -> immediate retry loop per tab | `processChatJob` returns `{ processed: false, capped: true }` when refused by the cap (`{ processed: true }` unchanged, `report-chat.test.ts:80`); the page waits 10 s before the next try when no request claimed; browser test with a capped fake API: at most 1 request per tab per 10 s | D5 A |
| E3 | [INFORMATIONAL] (8/10) `new-report-view.tsx:21-22`: `/health` is the site's feature switch; R5's 503 would break it and probe the GPU on every page load | `/health` stays 200 with `features` and the source stamp; new `/health/reader` probes reader and helper (3 s timeout) and answers 503 when either is down; the monitor watches `/health/reader`; unit test per state | D6 A (amends R5's endpoint) |
| E4 | [INFORMATIONAL] (8/10) `provider.ts:158`: a second key-refusal regex in the worker would be a hand-synced list | export `isKeyRefusal(message)` from `provider.ts`, used by the cooldown and the worker | necessary implementation of R6 (D24); no question |
| E5 | [INFORMATIONAL] (7/10) `scripts/build-api.mjs`: a commit stamped into a committed bundle is always the tag's parent | stamp git's tree ID of `src/` (`git rev-parse HEAD:src`, plus `-dirty` when src has uncommitted changes); `/health` shows it; checklist compares with `git rev-parse pilot-1:src`; unit test of the stamp | D7 A (amends R11's stamp) |

Design-twice (new readiness module): shape 1 `readiness.ts` probing the server (chosen, D3); shape 2 readiness
inside `aiStatus()`. Either way readiness takes the URL and token from `configuredProviders()`, never by re-reading env
(red flag 2, information leakage). Red flag 8 (hand-synced list) resolved by E4. Remaining hand-sync: the cap N in
Supabase secrets and `OLLAMA_NUM_PARALLEL` in the server `.env` live on two machines and cannot be derived; the T7
checklist states both must match. [INFORMATIONAL] (6/10)

### Section 2: Code quality

- [INFORMATIONAL] (8/10) `chat-documents.ts:330-334` replaces any non-`WorkflowError` message with generic text; R6's
  access-key message must pass through (implementation of D24, via `isKeyRefusal`).
- [INFORMATIONAL] (7/10) `scripts/prepare-chatbot-deploy.mjs:7-12` hard-codes one migration; T1 turns it into a list
  of (migration, output file) pairs so 007 and 009 come from the same code.
- Existing return shape `{ processed: true }` is asserted exactly (`report-chat.test.ts:80`); add `capped` only on refusal.

### Section 3: Tests (vitest unit/integration, Playwright e2e)

```
  CODEPATH                                  TEST                                     TYPE         STATUS
  009 generation (prepare script)           009 text has Prisma DDL + RLS line        unit         NEW (D25)
  claim with cap N (advisory lock)          6 concurrent claimers, cap 2 -> 2 RUNNING integration  NEW (D4)
    expired RUNNING not counted             crashed job + cap 1 -> new claim allowed  integration  NEW (D4)
  processChatJob capped                     returns {processed:false,capped:true}     integration  NEW (D5)
  chat page backoff                         capped fake API -> <=1 req/tab/10 s       e2e [->E2E]  NEW (D5)
  /health/reader states                     ok / unreachable / unauthorised / helper  unit         NEW (D6)
  /health unchanged + stamp                 200 with features and src stamp           unit         NEW (D7)
  key refusal -> FAILED at once             fake 401 -> 1 attempt, access-key message integration  NEW (D24)
  isKeyRefusal shared rule                  table rows: 401 text, 402, quota, other   unit         NEW (E4)
  AI_PROVIDER list / learning off / AI off  ai-provider.test:45, learning:213, ai-workflow:242  existing ★★★
  existing 2-way parallel claim             report-chat.test.ts:113                   integration  existing, stays green at cap 2
```

Value cards:
- 009: protects=hosted schema has LearningExample with RLS; fails_when=generator drops RLS or the DDL; why_new=no SQL-file test exists; seam=none; no_claim=a live Supabase apply (text check only)
- cap: protects=at most N readings run at once; fails_when=lock removed or expired leases counted; why_new=report-chat.test.ts:113 tests 2 claimers without a cap; seam=none; no_claim=GPU behaviour (fake reader)
- capped: protects=tabs back off when capped; fails_when=page retries at once; why_new=no test drives a refused claim; seam=none; no_claim=real network timing (mocked API)
- readiness: protects=monitor sees reader/helper down; fails_when=probe ignores 401 or helper; why_new=/health has no probe today; seam=none; no_claim=a real GPU server (fake server)
- key refusal: protects=wrong token fails fast with reason; fails_when=worker retries or hides message; why_new=no 401 test in two-step; seam=none; no_claim=Caddy's real 401 (fake fetch)
- stamp: protects=/health shows the src tree ID; fails_when=commit ID or a stale value is stamped; why_new=no build stamp exists; seam=none; no_claim=the pasted bundle matches (checked by hand at cutover)

Test gaps after approvals: none.

### Section 4: Performance

- No issues found. The cap count is covered by `@@index([status, nextAttemptAt])` (`schema.prisma`, DocumentExtractionJob);
  the advisory lock is held for one count and one update; `/health/reader` probes only when the monitor calls (every 5 min).

### Task amendments from the eng review

- T2 adds E1 (advisory lock, expired leases not counted, 6-claimer test) and E2 (`capped: true`, 10 s page backoff,
  e2e test); files add `src/app/(app)/reports/chat/chat-view.tsx`, `tests/integration/report-chat.test.ts`,
  `tests/e2e/chat-report.spec.ts`. Effort becomes human ~5h / CC ~35min.
- T3 becomes `/health/reader` (E3) in new `src/server/ai/readiness.ts` (D3), with readiness built from
  `configuredProviders()`; `/health` stays 200.
- T4 uses `isKeyRefusal()` exported from `provider.ts` (E4).
- T5 stamps the `src/` tree ID (E5); the T7 checklist compares it with `git rev-parse pilot-1:src` and states that the
  Supabase cap and `OLLAMA_NUM_PARALLEL` must match.

Outside voice (eng): codex not installed; the native fallback gave no complete report within five minutes and was
stopped. OUTSIDE_VOICE_UNAVAILABLE: missing coverage, not a clean review.

Approval readiness (eng): PASS. Checked D3 (structure), E1 (D4), E2 (D5), E3 (D6), E4 (D24, implementation of R6),
E5 (D7). Nothing pending.

```
REALITY: premise-table pass CEO premise table reused; eng premises quoted with file:line in E1-E5 src/server/workflow/chat-documents.ts:281
REALITY: already-done pass no commits on the touched files since 25 Nov except c0c2457 src/server/workflow/chat-documents.ts:354
REALITY: surface-check pass /health route and useApi caller verified src/app/(app)/reports/new/new-report-view.tsx:21
REALITY: binding-decisions pass CEO ledger R0-R12 honoured; E3/E5 amend R5/R11 by answer D6/D7 docs/plans/production-cutover-on-yes.md:1
REALITY: numbers pass effort marked as estimates; no measured claims added src/server/workflow/chat-documents.ts:354
REALITY: deferred-asks pass no linked issue docs/memos/sponsor-pilot-session.md:1
REALITY: pr-count pass direct pushes to the default branch, one wave, commit 9e6b7ed
```

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| CEO Review | `/plan-ceo-review` | Scope & strategy | 1 | CLEAR | mode: HOLD_SCOPE, 0 critical gaps |
| Outside Review | codex (not installed) → native Claude subagent fallback | Independent 2nd opinion | 2 | unavailable (outside) | CEO phase: 10 findings (native); 10 resolved; 0 unresolved. Eng phase: no completed review (native timed out at 5 min) |
| Eng Review | `/plan-eng-review` | Architecture & tests (required) | 1 | CLEAR | 5 issues, 2 critical gaps (E1, E2), all resolved by D4-D7 and R6 |
| Design Review | `/plan-design-review` | UI/UX gaps | 0 | — | — |
| DX Review | `/plan-devex-review` | Developer experience gaps | 0 | — | — |

- **OUTSIDE COVERAGE:** codex, plan-review phase, not installed in either review. CEO phase: a native Claude subagent completed (same harness, not outside coverage). Eng phase: the native fallback gave no complete report within five minutes; no completed review.
- **VERDICT:** CEO + ENG CLEARED — ready to implement after the sponsor's yes (memo kill/continue 19 December 2026).

NO UNRESOLVED DECISIONS
