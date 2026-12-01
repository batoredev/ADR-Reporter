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

## Approved remedies (from the review sections)

| ID and owner | Contract and evidence | Current | Proposed | Status | Exact approval and scope |
|---|---|---|---|---|---|
| R3 schema (S1) | Approve/return write `LearningExample` (`learning.ts:294`); no SQL past `008` | table absent on hosted DB | `supabase/migrations/009_learning_examples.sql` (rerunnable, with Prisma history row) + a test applying 001-009 to an empty DB and comparing to the Prisma schema | approved | D18 "A: 009 SQL + schema test" |
| R4 load (S1) | Worker 3 reads (`chat-documents.ts:354`) + browser 3; 140 s budget includes queue time | Ollama parallelism unset | `OLLAMA_NUM_PARALLEL=4` in compose; worker parallel reads from an env setting (default 3, clamp 1-6); cutover check: 6 fictional photos at once all under 140 s, else set both to 2 | approved | D19 "A: Set both sides + 6-photo test" |
| R5 readiness (S2/S8) | `/health` static (`routes.ts:81`); helper failures swallowed (`two-step.ts:1002`) | no signal | `/health` adds `reader: ok/unreachable/unauthorised`, `helper: ok/down` (3 s timeout, 60 s cache, never URL/token); free uptime monitor every 5 min emails the owner; 4-line runbook per state; unit test per state | approved | D20 "A: Readiness in /health + monitor" |
| R6 401 (S2) | `two-step.ts:865` generic 401; cooldown matches only "rejected the API key" (`provider.ts:158`) | 5 retries per page | map 401/403 in two-step to the `ollama.ts:117` key-error wording; unit test with a fake 401 | approved | D21 "A: Match the key-error wording" |
| R7 runbook (S9) | Manual dashboard deploys; 009 must precede the API | order and rollback unwritten | numbered cutover + rollback checklist in `docs/CHATBOT_SETUP.md` (rollback: `AI_PROVIDER=none`) | approved | D22 "A: Cutover + rollback checklist" |
| R8 config (S1/S3) | Premise 4 (D10); README `AI_PROVIDER=auto`; `LEARN_FROM_REPORTS` on unless `off`; README detector run `20261127-125942` vs tested `20261128-195650` | wrong values in README | README and checklist set `AI_PROVIDER=ollama`, `LEARN_FROM_REPORTS=off`, 2B + `OLLAMA_AGREEMENT_LOW=0.7` (R2), detector run `20261128-195650` | approved | D10 premise 4; D17 (R2); detector run is a factual correction |

## Section findings

- S1 Architecture: R3 CRITICAL (fixed by R3), R4 WARNING (fixed by R4), fallback applied (R8), single GPU accepted by premise 4.
- S2 Errors: 401 handling (R6), operator blind to helper/server failures (R5).
- S3 Security: Gemini fallback and learning default fixed by R8; institution approval of server location is a user-owned cutover gate (R7 step 1).
- S4 Data flow: no unhandled edge cases (idempotent uploads, leases with SKIP LOCKED, cold load).
- S5 Quality: no issues found.
- S6 Tests: approved tests R3, R4 (cutover check), R5, R6; existing `ai-provider.test.ts:45`, `learning.test.ts:213`, `ai-workflow.test.ts:242` cover provider lists, learning off, AI off.
- S7 Performance: R2 + R4; 2B with 4 parallel slots at 8192 context is an [estimate] that the R4 check verifies.
- S8 Observability: R5.
- S9 Deployment: R7; order 009 SQL -> secrets -> API -> checks; rollback `AI_PROVIDER=none` in under 2 min.
- S10 Trajectory: reversibility 4/5; debt: the 2B shortcut (decision `8a025c69`).
- S11 Design: SKIPPED (no UI scope).
