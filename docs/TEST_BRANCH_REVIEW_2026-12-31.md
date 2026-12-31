# ADR Reporter test branch review

**31 December 2026 · Test branch only · Fictional data only**

The reviewed application is `0cb5ef87bae938eea72afa2c8d1a21e838f6dd90` on
`claude/pack-prescription-death-checks`. The update from `dc12a88` spans 15 commits and 48 files.
The branch is ready for further testing. Hospital use remains on hold.

## What changed

- **Medicine identity.** The chat distinguishes a typed brand from a different brand on a photographed pack. It asks which product the patient took even if the typed brand also appears on the prescription. A prescription alone still permits a same-strength substitution under the current rule.
- **Strength and schedule.** A frequency or dose belongs to the strength it describes. The chat checks for denied instructions, preserves an early tablet count and can separate schedules for two strengths. It asks for details when it cannot place them reliably.
- **Treatment and suspected cause.** A clear statement that a medicine treated the reported reaction leaves the suspected cause question open. An ambiguous symptom can prompt clarification. A statement that a prescribed strength was never taken should not replace a different strength on the report.
- **Pack details.** The workflow keeps the selected product with its batch, expiry and manufacturer through changes of choice, undo and reopening. Older chats without a recorded answer ID use the message that settled the choice. An unknown pack choice remains visibly unconfirmed for both roles.
- **Approval.** The current policy permits approval with a provisional suspected medicine if both parties see the warning. An unresolved question about whether the patient died still blocks approval. A submission without a suspected medicine is refused.
- **API.** The generated API was rebuilt from the reviewed source. The local Edge tests used that bundle. Deploying the hosted API and confirming its version are separate steps.

## Verification on the reviewed application

| Check | Result |
| --- | --- |
| Unit tests | 5,787 passed |
| Server integration tests | 2,897 passed |
| Browser tests on Node | 59 of 59 passed |
| Browser tests on the local Edge bundle | 59 of 59 passed |
| PDF checker requests in that browser run | 4 of 4 returned HTTP 200 |
| Type checking, lint, formatting and site build | Passed |
| Independent local workflow checks | 503 of 503 passed |
| Historical private checks | 1,003 passed and 2 failed |

The independent checks included 488 submission observations. Of those, 470 reached approval and 18 stopped as expected because the report lacked a suspect. The other 15 checked the current form and outcome warnings. The historical tests for “No response” and “Maybe he died” derived the banner from seriousness alone. The current form also checks unresolved contradictions. Both cases passed with the current form logic. The historical failures are retained in the count.

The independent and historical suites are maintained outside this public repository. The totals above cover different, sometimes overlapping checks. They do not establish a clinical accuracy rate. No live model or hosted database was used for these workflow checks.

## Follow-up review

A subsequent source review raised four questions. The observations below distinguish what the tests assert from what still needs to be checked through approval and PDF export.

| Area | Evidence and follow-up |
| --- | --- |
| Typed brand and a different brand on a document | [The document test](../tests/integration/other-brand-other-strength.test.ts) currently expects a single entry for matching strength. Check whether the reporter and reviewer can both see the two sources. This is distinct from a photographed pack. |
| Contracted negatives | [The answer parser](../src/lib/domain/chat-answers.ts) normalizes contractions before testing for a denial. [Regression tests](../tests/integration/detail-with-its-strength.test.ts) cover contracted and unpunctuated answers. Verify the separate treatment-history question with a denied administration. |
| Uncertain extra ingredient | [The grouping test](../tests/unit/pack-groups.test.ts) distinguishes a confirmed additional ingredient but an uncertain one alone does not split the products. Verify preservation of both readings and visible uncertainty before pack details are reused. |
| Reversed mixture proportions | [The strength test](../tests/unit/double-strength.test.ts) expects the numeric comparison alone to return false for a reversed pair. Verify that the full workflow retains the printed order and requests clarification when the component mapping is ambiguous. |

## Remaining work

The team tracker records **26 of 38 tasks complete**. That includes 24 reported complete in the handover and two verified in this review. The 12 open tasks are grouped below. This is a task count, not a percentage of clinical readiness.

| Tasks | Evidence needed |
| --- | --- |
| IMG-02, IMG-03, IMG-05, IMG-06, IMG-07, IMG-08 | New labelled handwriting, reflective or damaged strips, multiple products, partial labels, linked views of the same pack and unfamiliar medicines. Start with 5–10 previously unseen products and their linked prescriptions. |
| CX-05, PK-08 | Freeze an independent evaluation set before tuning. Score wrong values, omissions, unsupported additions and unflagged errors. Have a second reviewer reproduce the results. |
| CHAT-10 | Independently labelled English conversations with expected answers, corrections and final report fields. |
| CX-09 | Compare approved snapshots with physical printouts, including continuation pages, decimal values and units. |
| PK-07, PK-09 | Verify the hosted migration history, upgrade, reader, API, website, fonts and report template together. |

The local Edge run recorded 48 soft CPU warnings. Measure a 20-photo upload with fictional data on the hosted service, including retries and timeouts. A successful preview page response does not verify the API, database or reader version.

See [local testing](LOCAL_TESTING.md) and [cloud testing](CLOUD_TESTING.md). Keep evaluation answers, private reports, photos, database backups and credentials out of Git. Clinical, privacy and operational approval remain separate prerequisites for patient use.
