# AI implementation and live setup

> Chatbot update (31 October 2026): the new report assistant adds private tables and a queue. Follow [CHATBOT_SETUP.md](CHATBOT_SETUP.md) for its required additive migration and deployment. The existing-feature description below predates that delivery.

Updated 29 October 2026. This document describes the current implementation; the original architecture plan records
the earlier prototype scope.

## Working architecture

The browser is a static Next.js export on Cloudflare Pages. It calls the authenticated API using bearer sessions.
The same API source runs in Node locally and is bundled into `supabase/functions/api/index.ts` for Supabase. Prisma
and PostgreSQL store the normalized report, private document bytes, extraction decisions, provenance and audit events.
All AI requests happen in the API. Provider keys stay on the backend.

```mermaid
flowchart LR
  UI[Structured form or guided questions] --> API[Authenticated API]
  API --> DB[(PostgreSQL)]
  API --> Router[AI router and shared Zod schemas]
  Router --> O[Ollama Cloud]
  O -->|failure or quota| G[Gemini]
  G -->|failure and paid switch enabled| C[Claude]
  Router --> Review[Human verification]
  Review --> DB
```

## Implemented workflows

| Feature                 | Behavior and durable records                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guided reporting        | Fourteen fixed question groups, two to four questions per group, mapped to existing PvPI fields. Answers use the same form validation, unknown flags, partial dates, autosave and submission path as structured reporting. Mode changes retain answers. The last visited group is saved in audit history.                                                                                |
| Guided AI follow-ups    | AI selects up to three permitted group IDs for missing, contradictory or potentially serious information. It cannot create questions or write answers. If AI fails, the next unanswered groups come from fixed rules.                                                                                                                                                                    |
| Document extraction     | JPG, PNG and PDF uploads; patient initials, demographics, reaction details, history, investigations and medication fields from prescriptions, lab reports, discharge summaries and notes. Source text and uncertain readings are shown. The reporter chooses suspected/concomitant placement and each accepted field. Duration never invents a stop date.                                |
| Extraction verification | Pending runs survive reload. The reporter can resume, edit, confirm uncertain readings, mark dates approximate, apply or discard. Applying checks the current report version, rejects duplicate item IDs and serializes simultaneous requests. Accepted/edited/rejected items and document provenance are stored. Investigation sources appear in review.                                |
| Narrative drafting      | Rough notes plus optional saved report produce an editable suggestion. Source text, current narrative changes and unmatched numeric tokens are available for comparison. Human verification is required. Append/replace saves clinical text and the complete audit record in one transaction. Overlong text is rejected without truncation. Pending drafts can be reopened or discarded. |
| Consistency checks      | Reads saved report fields and available extraction facts, with pending/verified/uncertain labels; rejected readings are excluded. The latest reading per document is used within a bounded context. Findings are suggestions, with evidence and a link to the relevant form section.                                                                                                     |
| Finding decisions       | Corrected, keep with explanation, or unsure. Decisions survive reload and appear on the submission, case and reviewer pages. A check is marked as old after report edits. Nothing automatically changes a clinical field or blocks urgent escalation.                                                                                                                                    |
| Provider resilience     | Ollama first, Gemini second. Unsupported document types, failures, quota errors, malformed JSON and timeouts move to the next eligible provider. Every reply is schema-validated. A shared deadline reserves time for later providers. Provider/model and failed attempts are recorded.                                                                                                  |
| Paid usage control      | `src/server/ai/config.ts` contains `export const ALLOW_PAID_AI: boolean = false;`. Claude is filtered from configuration and runtime routing and guarded in its adapter. Keys and environment ordering cannot override the flag. Enabled paid providers always follow preferred providers.                                                                                               |

No new database tables or migrations are required: assistance history is reconstructed from the existing append-only
audit log; extraction runs/items and field provenance use the existing models. Report saves and extraction/narrative
application lock the parent case before reading its version and rows, preventing concurrent overwrites.

## Provider configuration

Copy `.env.example` to `.env` for local development and configure your database. Add these backend secrets locally or
in Supabase Edge Functions → Secrets:

```dotenv
AI_PROVIDER=none
LEARN_FROM_REPORTS=off
OLLAMA_API_KEY=
OLLAMA_MODEL=gemma4:31b
GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.8-flash,gemini-3.5-flash-lite
```

An unset provider disables AI. Select each approved provider explicitly. The legacy `auto` setting only uses
a configured Ollama URL. A comma list enables fallback across providers. Ollama accepts images
in this application. A custom `OLLAMA_BASE_URL` can point at a reachable local Ollama server instead of Cloud. An Edge
Function cannot reach a server on your PC through `localhost`.

To allow paid Claude, change the boolean to `true`, add `ANTHROPIC_API_KEY`, optionally set `ANTHROPIC_MODEL`, then
rebuild and redeploy the API. Its default is `claude-sonnet-5-5`. There is no automatic paid opt-in.

The preferred providers have account-dependent quotas and billing. Use accounts without paid billing if free-only
usage is required. Exhausted quota produces fallback or an actionable failure; the app cannot change account billing.
See [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) and [Ollama plans](https://ollama.com/pricing).

Ollama Cloud does not support constrained structured output, so the adapter supplies the JSON schema in the prompt
and validates the response locally. Local Ollama uses its schema parameter. See the
[official structured-output documentation](https://docs.ollama.com/capabilities/structured-outputs).

## Verification and deployment

```bash
npm ci
npm run test:db:init          # uses TEST_DATABASE_URL; never the development database
npm test
npm run lint
npm run typecheck
npm run test:e2e              # static site + local API + fictional fixture responses
npm run ai:check              # all four AI tasks against configured providers; no database needed
npm run build:api             # regenerate the deployable Supabase function
npm run build                # regenerate the Cloudflare static site
```

`AI_PROVIDER=fixture` exercises saved responses for all four tasks without a key. Fixture success verifies application
plumbing, not a live provider's availability or extraction quality. The included integration tests also cover lab
results and discharge-summary values, uncertainty, stale previews, simultaneous edits/applications, private access,
durable narrative and finding decisions. The browser test covers mode switching and restoration after reload.

Deploy the generated API and static site together. Existing Supabase projects need no new migration for this AI
update. Existing database configuration can remain in Supabase; the local API needs `DATABASE_URL` separately.

## Remaining inputs for live completion

Local verification completed: 90 unit/PostgreSQL tests and all 12 browser scenarios passed, including the extractor
source-verification and patient-mismatch controls. Lint, TypeScript, formatting, the production static build and the generated
API build passed. All four smoke-check tasks passed with `AI_PROVIDER=fixture`. Live Ollama Cloud checks have now passed for all four tasks. The updated Supabase
function still needs deployment; PDF extraction awaits a Gemini key. Browser checks used an existing Chromium executable
through `TEST_BROWSER_EXECUTABLE`; normal setup can use `npx playwright install chromium`.

1. An Ollama Cloud API key and a Gemini API key, added to backend secrets. One key can run the supported tasks;
   both provide fallback, and Gemini enables PDFs while Claude is disabled.
2. Access to the existing Supabase project and Cloudflare Pages deployment to publish the prepared files, or have
   the project owner deploy them using the README steps. Supply a local database URL only if local operation is wanted.
3. An Anthropic key only if paid Claude is wanted later; keep the code flag false otherwise.
4. Run the live smoke check and review extraction on the fictional samples with those accounts. The question bank's
   field mappings are validated in tests; clinical acceptance of wording and AI quality requires human review.

Keep keys in `.env` or the provider-secret screens. They are not needed in browser configuration or source files.

## Extractor accuracy checks

Live Ollama Cloud verification on 29 October 2026: `gemma4:31b` passed all 24 checked expectations for the clean
prescription and all 22 for the scanned prescription, with no additional evidence warnings on either response. The
PDF benchmark cases remain uncovered until a PDF-capable provider is configured. This is a limited sample result,
not a guarantee of accuracy on other documents. The Ollama key is configured in private backend environment files.

Extraction is deliberately conservative. It does not treat an issue date as a start date, calculate a stop date from
duration, replace a prescribed unit count with medicine strength, infer a generic drug or route, or treat “improved”
as a resolution date. The saved prescription fixture now preserves `1 cap` and `1 tab`, with unrecorded start dates null.

`extraction-quality.ts` checks source quotes for unsupported numbers/units, date components and meanings, ambiguous
numeric dates, missing evidence, inferred identifiers/names/routes, age/weight units and possible duplicate rows.
Questionable values are marked uncertain and remain unselected. Explicit approximate wording retains the approximate
date indicator. Unreadable replies are rejected and the next eligible provider is tried. Source page numbers are shown
when supplied. Applying values requires source verification; different patient initials require a separate confirmation.

The live benchmark is in `samples/extraction-benchmark.json`. Its prescription expectations were transcribed from the
actual clean and scanned images (these are different patients and different medicines). PDF expectations come from the
generated fictional lab and discharge documents. The benchmark checks both expected values and important null fields.

```bash
npm run ai:evaluate                     # configured provider chain, all four documents
npm run ai:evaluate -- --provider=gemini # test Gemini separately
npm run ai:evaluate -- --provider=ollama # image coverage only; PDFs report NOT COVERED
```

Results and individual failures are saved under `test-results/extractor-benchmark/`. This command requires live keys
and refuses fixture mode. Passing the supplied expectations is evidence about these samples; it does not establish
perfect extraction on arbitrary documents. Source quotes and page references are model-produced and still require
comparison with the original. The image benchmark has now passed with live Ollama credentials as recorded above. PDF coverage is still pending.

### Reading medicine packs

Medicine boxes, strips and covers are the main thing reporters photograph, so pack reading gets the most care.
The structuring instructions cover every common label (Batch No., B.No., LOT, BN; MFG, MFD, D.O.M.; EXP, Use
before), dates as printed ("MAY.2026", "05/26"), labels printed in one column with the stamped values beside
them, and "Manufactured for X by Y". After the model, fixed rules in `reviseReading` correct its predictable
slips on a pack:

- brand and generic text read the wrong way round are swapped back;
- a face showing only generic text has no brand (name empty), never an ingredient as the name;
- the brand takes the strength printed beside it on its own line ("Dolo" on a line "Dolo 650" is "Dolo 650");
- the composition is the whole ingredient block after "contains", or the generic line on the front, never the
  brand line, a pack size or a fragment;
- the manufacturer is the company after Manufactured by, Mfd. by or Made in India by, or after "by" in
  "Manufactured for X by Y"; never the marketer; none when the pack names no maker;
- Hindi or regional-language text printed beside the English is dropped from mixed lines;
- every pack date format is read: "05/2026", "05/26", "MAY.2026", "MAY-26", "MAY'26";
- a company, a category ("Antiseptic, Anti-inflammatory"), a price, a pack size or a picture of the tablet ("White Day
  Tablet") is never the name and never a second medicine;
- the words printed around the composition (category, company, pack size, slogan, the brand again) are taken out of it,
  and an ingredient the app has no entry for is kept when the pack prints it as the content;
- "12 µg" stays 12 mcg, "β-sitosterol" is beta-sitosterol, "HCI" is HCl;
- when the text check reads the brand differently, both spellings are kept and the reporter picks one.

On a prescription, a frequency or dose the model left out is taken from the medicine's own line or the two lines under
it ("3 ML TDS", "T.i.d.", "Q6H", "0-0-1", "1 tablet twice daily"), up to the next medicine. Two different frequencies
are left empty, "OD" on an eye medicine is the right eye, and "10 tablets" or "100 ml" is how much to buy, not a dose.

`npm run ai:evaluate-synthetic -- --data=ml/data/vision-packs` scores the whole reading path on drawn pack
photos with known answers (`ml/vision/render.py --kinds pack`, with `--hard` for poor photos), and reports
wrong values shown as certain separately from wrong values flagged for checking.

#### Trained structurer (27 November 2026)

`adr-structurer:v2` is Qwen3-0.6B fine-tuned locally (LoRA, 3,200 synthetic examples, 45% packs, about 1 h 46 min
on an RTX 3050). Load it with `ollama create adr-structurer:v2` from the run's GGUF and Modelfile, then set
`OLLAMA_TEXT_MODEL=adr-structurer:v2`. Results with the double read and the pack rules:

| | qwen3:4b | adr-structurer:v2 |
|---|---|---|
| Reporter's 8 real photos | 81/84, 64-178 s per photo | 82/84, 6-39 s per photo (all 5 pack photos perfect) |
| 40 drawn packs | brand 22/40, composition 18/40, batch 17/19, expiry 16/17, maker 17/22 (before the rules) | pack type 40/40, brand 34/35, composition 38/40, batch 18/18, expiry 17/17, maker 19/19; 9 s each |

On the drawn packs, v2 showed one wrong value as certain out of about 170 (a composition missing the full stop
in "eq. to"). The other miss was a misread brand, which was flagged for checking. Synthetic held-out set (brands,
reactions and wording never trained on): field accuracy 99.6%.

#### Brand names on real boxes (29 November 2026)

`npm run ai:evaluate-pack-names` reads 50 phone photos of real medicine boxes (Kaggle "Mobile Captured
Pharmaceutical Medication Packages" by aryashah2k, CC BY-SA 4.0; never used for training) and checks the brand
(`samples/pack-names-benchmark.json`). Use `npm run ai:evaluate-pack-names -- --set=unseen` for the other 25 boxes.
The current scorer reports exact name and composition together for photos with printed ingredients. It requires
one medicine, one associated composition and the full set of ingredient and amount pairs. It ignores case and
spacing between numbers and units, accepts common microgram symbols and allows complete pairs to change order.
It preserves the printed numerator and denominator. For example, 125 mg/5 mL and 250 mg/10 mL are different
transcriptions. Extra text, alternate wording and ambiguous readings need review against the source photo.
These checks measure transcription agreement. They do not verify a product or authorise merging report entries.

The historical model comparisons below used the earlier scoring rules. Re-evaluate from the original photographs
before comparing a new model. Older saved answers lack the full set of medicine and composition readings.

`adr-structurer:v3` was trained like v2 but on 6,000 examples, with 70% of packs drawn from 158,000 real Indian
products (Kaggle "Indian Pharmaceutical Products", MIT licence; `ml/structurer/catalogue.py`), about 4 h 27 min.
On synthetic held-out examples it beat v2 (exact readings 99.5% against 95.5%; hard set 84.7% against 79.0%), but
not on real boxes. Same day, both with `qwen3-vl:8b-instruct` and the pack rules:

| | adr-structurer:v2 (in use) | adr-structurer:v3 |
|---|---|---|
| Brand right, 50 real boxes | 46/50 | 41/50 |
| Wrong brand shown as certain | 2 | 5 |
| No name | 1 | 2 |
| Composition read | 33/50 | 32/50 |
| Reporter's 8 real photos | 82/84 | 82/84 |

v3 often put a category or the generic where the brand goes ("MOUTHRINSE FOR GUMS" for Gengigel, "Mucolytic
Bronchodilator" for Mucophylline, "Norethisterone Acetate 5mg" for Steronate). v2 stays in use. Both missed the same
four boxes: Acretin read as "ACRETTINO" and Visceralgine as "VISERALGINE" (shown as certain), Megamox with no name,
and Mupirax read as "GLOBAL NAPI" (flagged). A structurer change is kept only when it does better on the real-photo
tests, not on synthetic scores alone.

`adr-structurer:v4` is a larger base, Qwen3-1.7B, trained on v2's 3,200 examples with 4-bit (QLoRA) training so it
fits a 4 GB card (`ml/structurer/train.py --base Qwen/Qwen3-1.7B --four-bit`, about 3 h 25 min, about 2.3 GB of GPU).
On synthetic held-out examples it tied v2 (exact readings 96.7% both) and did better on the hard set (93.3% against
88.3%). On the real photos it did worse, so v2 stays in use:

| | adr-structurer:v2 (in use) | adr-structurer:v4 (1.7B) |
|---|---|---|
| Brand right, 50 real boxes | 46/50 | 43/50 |
| Wrong brand shown as certain | 2 | 3 |
| No name | 1 | 3 |
| Composition read | 33/50 | 33/50 |
| Reporter's 8 photos | 78/80 | 78/80 |

v4 got none of v2's four missed boxes right and missed three more: no name on Celebrex and Zantac, and "RAPID
RELIEF" shown as certain for La-vie. It also put the brand Megamox into the composition. On the 8 photos both missed
the same two: the nasal spray on the handwritten Flutifer prescription, and the Moxikind back, where both took
"equivalent" (from "equivalent to Clavulanic Acid") as the name. A name beginning "eq." or "equivalent" is now
treated as composition text, and the Moxikind back scores 8/8 again.

#### Names and compositions on real boxes (20 December 2026)

Earlier "composition read 33/50" only counted boxes where the app filled in some composition. The benchmark now holds
what each box prints, read by eye, and scores every ingredient and strength, extra words, contents the photo does not
show, and one pack read as two medicines. `npm run ai:evaluate-pack-names` scores the 50 boxes;
`-- --set=unseen` scores 25 other products (`samples/pack-names-unseen.json`).

| | 50 boxes, before | 50 boxes, after | 25 unseen boxes, first run | 25 unseen, after fixes |
|---|---|---|---|---|
| Name right | 44/50 | 50/50 | 23/25 | 25/25 |
| Wrong name shown as certain | 2 | 0 | 0 | 0 |
| Contents complete, where printed | 29/42 | 42/42 | 21/21 | 21/21 |
| Extra words in the composition | 7 | 0 | 0 | 0 |

The rules were written while looking at the 50 boxes, so 50/50 and 42/42 show that the known mistakes are fixed, not
how it does on every box. The fair number is the first run on the 25 unseen boxes. It also showed six faults, since
fixed (a brand of initials, a price as the name, a brand read into the composition, a tablet's picture as a second
medicine, a lost Greek letter, a word the text check had cut short), so those 25 are no longer unseen: a new set is
needed for the next fair score.

### Final check (30 November 2026)

The finished local setup (`qwen3-vl:8b-instruct`, `adr-structurer:v2`, the pack-date helper, the double read at
0.5/0.9), the day's last runs:

| Test | Result |
|---|---|
| Reporter's 8 real photos | 83/84 (only the Flutifer nasal spray missed) |
| 50 real boxes | brand 46/50, wrong shown as certain 2, no name 1, composition 33/50 |
| 58 real strips | expiry 57/58, batch 32/35, wrong shown as certain 0 |
| Typed answers, first 12 conversations | 168/168 fields, 0 unexpected questions, 0 asked again |
| Typed answers, second 8 conversations | 124/124 fields, 0 unexpected questions, 0 asked again |
| Automated tests | 249/249 |

How to run it on this laptop is in `docs/LOCAL_TESTING.md`.

### Running the models in production

`deploy/model-server/` runs everything on one GPU machine with Docker: Ollama with the vision, structurer and chat
models, the pack-date helper, and a Caddy gateway. The gateway serves HTTPS, requires the access key
(`OLLAMA_API_KEY` in the app) and lets through only reading requests. Its README gives every step and the Supabase
secrets. Chat answers and narratives go to `OLLAMA_CHAT_MODEL` (a general model such as qwen3:4b), never to the
trained structurer, which is trained only to structure document readings.

### Reading a pack's batch and date block close up

On a strip, the batch number and dates are a small stamped block, often printed sideways or photographed upside
down. A small detector finds that block so the reader can read it a second time, close up.

- Data: the Roboflow Universe dataset "major project" by college-hxirw
  (https://universe.roboflow.com/college-hxirw/major-project-8anow, CC BY 4.0). It has 1,716 real strip and pack
  photos with boxes around each name and date. `ml/detector/download.py` downloads it to `ml/data` (gitignored) with
  its credit; it needs `ROBOFLOW_API_KEY` in `.env`. Its 507 "valid" photos are only used for testing. The same
  strip was often photographed twice in a row, with one shot in each split: `ml/detector/leaks.py` lists the 31
  training photos that copy a test photo, and training leaves them out (`--exclude`).
- Extra data: "medicine strips" (Roboflow Universe, CC BY 4.0), whose batch_info box is the same block
  (`--extra-strips`). Its uploader saved each photo at several turns across all splits, so its 248 training photos
  that share a source photo with its test split are left out too (`leaks.py --by-name`).
- Detector: `ml/detector/train.py`, a torchvision Faster R-CNN with a MobileNetV3 backbone (BSD licence), starting
  from COCO weights. About 25 minutes on an RTX 3050; the best round is chosen on held-out training photos, never on a
  test set. Whole batch/date block covered on the 507 test photos, without leaked photos in training:

  | Training data | Blocks covered | False detections | Strips test |
  |---|---|---|---|
  | major project | 439/494 (88.9%) | 16 | |
  | major project + medicine strips (in use) | 452/494 (91.5%) | 17 | 26/35 (74.3%) |

  The first model reported 91.9%, but it had trained on near-copies of test photos.
- Helper: `ml/detector/serve.py --model ml/runs/detector/<run>/model.pt` runs next to Ollama on the same machine.
  It listens on 127.0.0.1:11500 and returns the block cut out, enlarged and turned both ways. Set
  `PACK_DETECTOR_URL=http://127.0.0.1:11500`. If the helper is not running, photos are read as before. It runs on the
  processor (0.2-0.3 s per photo) unless the graphics card has 10 GB or more, so that the reading model gets the
  card's memory; `--device cpu` or `--device cuda` decides it by hand.
- In the reader: for a single-medicine pack, each turn of the block is read like a photo (double read included),
  and the turn that yields more of batch and expiry is used. `combineReadings` merges it with the whole-photo
  reading. Agreeing values are trusted. A value only one reading has is used and shown for checking. When the two
  differ, the whole-photo value is kept and shown for checking.
- Measured through the app on 30 of the test photos, whose batch and dates were read by hand
  (`samples/pack-dates-benchmark.json`, `npm run ai:evaluate-pack-dates -- --full` with the helper running):
  expiry 24/30 and batch 12/18 from the whole photo alone; 27/30 and 13/18 with the close-up. No wrong value was
  shown as certain either way. It adds about 30 s per pack photo.
- Vision model (28 November 2026), same tests, helper running, structurer `adr-structurer:v2`:

  | `OLLAMA_MODEL` | Strip expiry | Strip batch | Wrong shown as certain | 8 real photos | Per photo, RTX 3050 4 GB |
  |---|---|---|---|---|---|
  | `qwen3-vl:2b-instruct` | 27/30 | 13/18 | 0 | 82/84 | 6-39 s |
  | `qwen3-vl:4b-instruct` | 26/30 | 11/18 | 0 | 76/79 (one Ollama error) | about 4 min |
  | `qwen3-vl:8b-instruct` | 28/30 | 16/18 | 0 | 82/84, all five packs right | 1-7 min |

  The 8B model is the most accurate on packs and is the one to use. It is slow here only because it does not fit
  in 4 GB and partly runs on the processor; on a GPU that holds it, it takes seconds. On the laptop, set
  `AI_TOTAL_TIMEOUT_MS` and `OLLAMA_TIMEOUT_MS` to 600000: the local API server allows long readings (and keeps the
  reading job's lease longer than the reading), while the deployed Edge Function stays at 140 s.
- Long readings on a laptop (29 November 2026). Two causes stopped some photos with "Could not reach Ollama" well
  inside those limits:
  - Node's `fetch` gives up when a server sends nothing for 5 minutes, and Ollama used to send nothing until its
    whole answer was ready. The app now asks Ollama for a streamed answer (`readOllamaReply` in
    `src/server/ai/ollama.ts`), which starts arriving within seconds; an error sent part-way is still an error.
  - With little free memory, Ollama's model runner can spend 5 to 16 minutes saving and restoring its RAM prompt
    cache before it starts reading (seen here with about 1 GB of 15 GB free). On such a machine, turn that cache
    off: set the Windows user environment variable `LLAMA_ARG_CACHE_RAM=0`
    (`[Environment]::SetEnvironmentVariable("LLAMA_ARG_CACHE_RAM", "0", "User")`), then quit and restart Ollama.
    A server with plenty of free memory does not need it.
- 58 strips (29 November 2026). 28 more strip photos were read by hand (ids 30-57 in
  `samples/pack-dates-benchmark.json`; `--ids=30-57` scores only them). With the 8B model, `adr-structurer:v2`,
  the helper running and the cache setting above:

  | Strips | Expiry | Batch | Wrong shown as certain |
  |---|---|---|---|
  | First 30 (same as before) | 28/30 | 16/18 | 0 |
  | New 28 | 25/28 | 14/17 | 0 |
  | All 58 | 53/58 | 30/35 | 0 |

  Every miss is a blank or a value marked for checking, never a confident wrong one. Five expiries are missing:
  in three the date was not found, and two photos were refused because their two readings disagreed. The batch
  misses are a letter or digit dropped or added (DSB103008AS read as DB103008AS, CP21124 as CP211124), a suffix
  lost ("BT-197 J"), and one manufacturing-date line read as the batch ("MFG.11/2022 PER 10 CAPS."). A batch that
  begins with Mfg, Mfd, Exp, M.R.P. or "Use before", or ends in a tablet or capsule count, is now left blank. About
  6 minutes per photo on this laptop.
- 58 strips again (30 November 2026), with that batch rule and refusal off: expiry 57/58, batch 32/35, wrong
  shown as certain 0. The two strips refused before (ids 24 and 52) were both read right, and the new refusal line
  (0.5, see the double-read check below) refuses none of the 58, so these are the scores the app gives now. The one
  missing expiry (id 06) was not found; the batch misses are DSB103008AS, BT-197 J and CP21124, all flagged.

### The text check: a second, independent reader

A vision model can misread a code the same way twice ("DB103008AS" for DSB103008AS), and reading again does not show
it. So the helper also reads the photo with an ordinary text recogniser, RapidOCR (PP-OCRv6, Apache 2.0, on the
processor), at the same time as the model: `POST /read-text` gives the lines of the whole photo and of the batch and
date block each way up, with a confidence for each line. It only checks the model and fills a missing batch or
expiry; it never replaces the model's transcript. `src/server/ai/printed-check.ts` holds the rules:

| What the text reader saw | What happens |
|---|---|
| the same batch or expiry | it is trusted |
| one character different, on a clearly read line | both are kept, the field is marked, and the reporter picks one with one tap |
| a labelled batch or expiry the model left out | it is filled in and marked for checking |
| nothing like it | the model's value is treated as before |

It checks a pack's composition too. Where glare hides print, the model fills the gap with something that fits: on a
smaller copy of a prednisolone box (Predsol) it read "Hydrocortisone Sodium Phosphate" both times, and that was shown
as certain, while the text reader had "isolone". Now an ingredient the text reader does not support, or a strength
whose number it read nowhere on the pack, is marked for checking; the text itself is never changed. A word that is
itself another known ingredient is no support (prednisone for prednisolone). On saved readings of the 63 boxes that
print their contents, 4 right compositions are newly marked. Each right ingredient was also replaced by its five
closest look-alikes: 322 of 330 were caught.

Reading strips live on 20 December 2026 showed three more faults, each fixed with a test: an ingredient the model
misspelled is spelled as the text reader clearly read it when that is a known ingredient ("Glimipride" to
Glimepiride); a strength printed right after its ingredient is put back when the text model dropped it ("Rabeprazole
Sodium IP ........ 20mg"); and a pack without a brand gets the one printed with the composition's strength
("PARACIP-500"), marked for checking.
A composition where one known ingredient has a strength and another has none is marked too; that newly marks none of
the 63 boxes.

Ollama's version matters: 0.40.25 looks at photos at 2.2 megapixels at most, 0.40.19 at 4.2, and the same strips gave
slightly different text. Score the version the model server will run before changing it.

When it disagrees at 0.93 confidence or more, its value is shown first, otherwise the model's is. A labelled expiry
counts only next to a manufacturing date 5 to 61 months earlier.

It also saves time. When at least 90% of the transcript's words are in the text reader's lines, the photo is clear
print and the second vision reading is skipped. When both batch and expiry are confirmed, the close-up is skipped.
On the sample photos printed documents scored 0.93-1.00 and handwriting 0.78 or less, so handwriting is still read
twice. Without the helper, or with one that has no text reader, photos are read as before.

Measured on 19 December 2026:

- The rules on the saved readings of the 58 strips: of the 35 batches read by hand, 25 were confirmed and all 25 are
  right. The three misreadings (DSB103008AS, BT-197 J, CP21124) were each caught with the right value offered. On one
  strip (id 17) a right batch was questioned; the model's value stays first there.
- Twelve of those strips read live through the whole path (ids 1, 2, 6, 17, 21, 24, 28, 31, 35, 43, 45 and 52, which
  include every earlier mistake): expiry 12/12, batch 10/10, no wrong value shown as certain. On 30 November the same
  twelve scored 11/12 and 7/10. The last expiry came from a fix after the live run, scored on its saved readings: the
  date had been picked up with the next column still attached ("JUL.25 (INCLUSIVE OF ALL TAXES)"). On ids 21 and 24
  the two readers differ by one digit that is hard to make out by eye too, so the reporter is asked. The other 46
  strips were not read live again.
- Four whole reports from real photos (`npm run ai:evaluate-report`, `samples/report-benchmark.json`): 82/82 fields,
  no wrong value shown as certain, 37 questions, none needless. Before the check it was 81/82, with one wrong batch
  shown as certain. These are four reports whose answers were written by the same hand as the rules, so this shows
  that the known mistakes are fixed, not how it does on every document.

### Foil that repeats its text

A strip prints the same block many times, and the model can go on copying it until its length limit, before it
reaches the batch and date stamp. `isStuck` in `two-step.ts` closes the connection after 30 lines in a row that say
nothing new, which also stops the model. On 53 saved readings it stopped the four that were stuck, up to 64% earlier,
and lost nothing but a half-written last line; in the others at most 16 repeated lines came before a new one. The batch
and dates then come from the close-up and the text check.

### The double-read check

A small vision model does not leave a photo it cannot read blank: it invents a plausible document. On drawn
photos of hurried handwriting (`ml/vision/render.py --hard`), `qwen3-vl:2b-instruct` returned invented medicines,
doses and dates for about one photo in five. Text invented in this way changes when the question is reworded;
text that is really on the page does not. So the two-step reader reads every photo a second time with
differently worded instructions (`CHECK_PROMPT`, temperature 0, right after the first reading while the model
is still loaded) and compares the two readings word by word:

- under 50% agreement nothing is filled in, and the reporter is asked to retake the photo or type the details;
- under 90% the reading is marked partly readable and every value in it is marked uncertain;
- any value that the second reading does not contain, and whose line it does not mostly contain, is marked
  uncertain, so the reporter checks it at the final confirmation.

The thresholds were set for `qwen3-vl:8b-instruct` on 30 November 2026, with refusal off
(`OLLAMA_AGREEMENT_LOW=0`) so every photo's agreement was recorded, on the 58 real strips and on 60 drawn photos
of hurried handwriting and poor phone shots (`ml/data/vision-hard`, `npm run ai:evaluate-synthetic`):

| Agreement | 58 real strips | 60 drawn hard photos |
|---|---|---|
| under 0.5 | none | 3, all invented: wrong document type and wrong medicine |
| 0.5 to 0.7 | 2, both read right (0.555, 0.634) | 1, medicine name wrong but flagged |
| 0.7 to 0.9 | 6, every expiry right | 5 medicine names wrong and not flagged (Lorazepam for Levocetirizine, Omeprazole for Pantoprazole) |
| 0.9 or more | 50 | the rest; misreadings made the same way both times |

The earlier 0.7 refusal (set for the 2B model) turned away two real strips the 8B read right. Flagging everything
under 0.9 turns those five unflagged wrong names into flagged ones. With refusal off the 58 strips scored expiry
57/58 and batch 32/35, with no wrong value shown as certain. The check adds one vision call, skipped for clear print that the text check confirms. If that call fails,
the first reading is used as before. `OLLAMA_DOUBLE_READ=off` turns it off. It cannot catch a misreading the model
makes the same way both times: on the drawn photos 7 medicine names at 0.9 or more were wrong and not flagged
("Glyconet" for Glycomet, "Amiodipine" for Amlodipine), which is why every reading is shown to the reporter to
confirm.

### Learning from submitted reports

Learning is disabled unless `LEARN_FROM_REPORTS=on` is explicitly set. Redaction is best effort and the output
can still identify individuals. Treat transcripts, readings and corrections as sensitive. On submission
`captureLearningExamples` (`src/server/workflow/learning.ts`) compares each eligible reading with
what the reporter finally confirmed and saves one `LearningExample` per document:

- a reading the reporter used and then changed or removed becomes a correction;
- a medicine's name, batch, manufacturer, dose, route or frequency the reader missed is filled in only when the
  confirmed value is written in that document's own text. A partial batch number or a dose cut off before its
  denominator is insufficient. Verify the match belongs to the right medicine before using the example.
- a correction the transcript does not contain (the photo was misread) marks the example not trainable for the
  structuring step; it is exported separately for checking.

A reviewer's approval marks the report's examples `APPROVED`, and returning the report puts them back to `SUBMITTED`.
`npm run ml:export-learning` writes approved examples to `ml/data/real/` (gitignored). About one report in five goes
to a real test set, chosen by a stable hash. `ml/structurer/train.py` mixes the rest into training: each real example
counts three times, and one the reporter corrected counts six times. The real test set is then scored on its own.
Export and Python training require the opt-in in their own process environment. Disabling collection does not
erase historical examples or exports. Before turning it on for real patients, confirm that the institution's
consent and data-protection terms cover using de-identified report data to improve the tool.

### Report assistant readings of real photos

`samples/chat-extraction-benchmark.json` holds hand-transcribed expectations for the reporter's own test photos
(handwritten Flutifer prescription and pack, a paediatric prescription with four syrups, Meftal-P strip, Moxikind
front and back, a loose batch/expiry photo, a US practice script). The photos stay outside the repository:

```bash
npm run ai:evaluate-chat -- --dir="C:/Users/<you>/Desktop/adr-samples"            # all photos
npm run ai:evaluate-chat -- --dir="..." --only=paediatric-rx-four-syrups --runs=3 # repeat one photo
```

It uses the same instructions and schema as the assistant and saves every reading under
`test-results/chat-extraction/`. On 25 November 2026 it could not run: the Ollama Cloud account returned 402 (usage
allowance used up) for every model, and no Gemini key is set locally. How the assistant connects readings and what
it asks is covered without the AI by `tests/integration/report-chat-samples.test.ts`, which gives each photo the
reading a careful reader makes of it.

### Several photos of one medicine

A medicine is photographed several times: the prescription, the front of the box, its back, the strip.
`src/lib/domain/pack-groups.ts` decides which photos show the same medicine and the same pack, and
`autoApply` in `report-chat.ts` enters each medicine once:

- **Name.** The prescription's spelling is used, with what the pack adds in brackets: "Flutifer Nasal spray
  (fluticasone furoate ...)". A medicine that is not on the prescription is named from its pack, brand then
  composition. A name the reporter changed in the form is never rewritten.
- **One medicine, one entry.** Photos belong together when the names are the same, one is a spelling slip of the other,
  or the same telling batch number is on both. Two brands of one ingredient are one medicine with two packs.
- **One pack.** Batch, expiry and maker come from one pack, never a mixture. A batch number read with one character
  different on two photos with the same expiry is one pack, and both readings are kept.
- **Never decided silently.** Two names that only look alike are not merged: the reporter is asked once, with two
  buttons. On 141 real product names, 5 of 9,870 pairs would lead to that question, and no two products were merged.

What the photos say about each medicine is saved once, as one object in the conversation's state (`state.medicines`),
instead of one set of values per photo. The photos are referred to by document id and page:

```json
{
  "name": "Tab Paracetamol 650 mg (Crocin 650)",
  "prescribed": "Tab Paracetamol 650 mg",
  "brand": "Crocin 650",
  "spellings": ["Tab Paracetamol 650 mg", "Crocin 650", "Dolo 650"],
  "packs": [
    { "name": "Crocin 650", "batch": "CR10001", "expiry": "2027-05", "photos": ["<document id>:1"] },
    { "name": "Dolo 650", "batch": "DL20002", "expiry": "2028-01", "photos": ["<document id>:1"] }
  ],
  "documents": ["<document id>", "<document id>", "<document id>"]
}
```

Questions that come from the photos, each asked once and only when the photos cannot settle it:

| Situation | Question |
|---|---|
| two names written almost alike, on different documents | are they one medicine? (two buttons) |
| photos of two packs | which pack did the patient take? (a button for each, with batch and expiry) |
| a batch, expiry or name that was hard to read | is it right? (yes, the right value, or a closer photo) |
| a batch, expiry or name read two ways | which is printed? (two buttons) |

`npm run ai:evaluate-duplicates` tests this on real photos: a typed prescription for two medicines, then three photos
each of five boxes, taken with different phones. The report must end with five medicines, each once, the prescribed ones
spelled as prescribed. On 20 December 2026 the 16 photos gave exactly those five, with Zantac and Zyrtec, which look
alike, kept apart. The boxes were only photographed from the front, so joining a front, a back and a strip of one pack
is tested on the reporter's few sample photos and with mocked readings (`tests/integration/report-chat-packs.test.ts`),
not yet on many real packs.

Two entries are joined only when nothing in their names tells two products apart (`differentProducts` in
`src/lib/domain/medicines.ts`, 21 December 2026): another form (tablet, syrup, gel, drops), another slow-release or
strength kind (XR, DSR, DS, forte), another salt (tartrate or succinate), another listed brand, or strengths that do not
fit (Dolo 500 and Dolo 650; Augmentin 625 does fit 500 mg + 125 mg). Before, any later answer joined Metformin 500 mg
and Metformin XR 500 mg, Pantoprazole and Pantoprazole DSR, or Diclofenac gel and Diclofenac 50 mg, and the second
was gone with nothing said. Now both stay, with the "listed twice" note.

The pack the reporter chose decides the rest (`brandOnPacks` in `src/lib/domain/pack-groups.ts` and the chat workflow,
21 December 2026). When two packs of one medicine are two products, the report takes the name and the route of the
chosen pack, before the question and after it; two photos of one pack never count as two products. A batch, expiry or
maker that only the other pack showed is removed once the chosen pack does not show it. Before, a tap on Dolo 650 left
"Dolo 500" beside the batch of the Dolo 650 pack, tablets kept the route of the gel, and the maker of the other pack
stayed beside the chosen batch. A prescription and a pack that are another type or salt of one medicine (Metformin
500 mg and Metformin XR 500 mg) get one "to check" note (`productDifference`); strength and form already had their own.
Dates that cannot both be right are told in the chat as soon as they are filled in, not only on the form and the submit
page.

### Typed answers in the report assistant

`samples/chat-answers-benchmark.json` holds 12 fictional reporters, each a full conversation: clean sentences,
hospital shorthand, everything in the first answer, an infant, typing mistakes, month-and-year dates, "not known"
answers, prescription notation. `npm run ai:evaluate-chat-answers` holds each conversation with the real assistant
(the chat model and every fixed rule after it) and scores the filled-in form. It needs the local database, never
the hosted one:

```bash
DATABASE_URL=postgresql://adr:...@127.0.0.1:54330/adr_test npm run ai:evaluate-chat-answers [-- --only=<id>]
```

Results with `OLLAMA_CHAT_MODEL=qwen3:4b` (29 November 2026), about 10 s per answer on the laptop:

| | Fields right | Questions not expected | Asked again |
|---|---|---|---|
| First run | 136/168 | 14 | 4 |
| After the fixes below | 168/168 | 0 | 0 |

What the model got wrong, now settled by fixed rules:

- Short option answers ("better now", "not recovered yet", "not given again", "stopped it") are read from their
  words when exactly one option fits and nothing negates it. The model had read "not given again" as the suspected
  medicine being a treatment.
- "Not applicable" is the answer, not "not known", where it is a listed option.
- "Amoxicillin stopped." (written from the action taken) no longer counts as the treatment: treatment and history
  are asked together, and what was given is added to the stop ("Amoxicillin stopped; Cetirizine 10 mg given.").
- In that answer, a medicine named outside the history part ("Inj Avil 1 amp IM stat. Known hypertensive.") was
  given for the reaction, without a role question; one after "allergic to" is not a medicine in the report.
- History told in that answer is kept in the reporter's own words when no reading gave it ("ORS given, known
  diabetic"; seen lost on 20 December 2026 when the chat model did not answer). An answer that only the fixed rules
  could read says so in the reply, and what is still missing from an optional question is asked once more.
- The rules that read a short answer without the AI accept it only when every word is accounted for (audit of 20
  December 2026). Before, "not fully recovered" was stored as Recovered, "advised to stop" as Drug withdrawn, and "Pt
  developed itching since yesterday" as the reaction "Pt". Anything else goes to the AI reading, or is asked again.
- What the AI reads from a typed answer is held to the reporter's words (`src/lib/domain/model-answers.ts`, 20 December
  2026). Its quote proves little, because it often quotes the whole message. Treatment and history are written in the
  reporter's words; a date, dose, frequency, route or reason must be one the message gives, or it is left out and stays
  visible as missing. Before, "He also takes Clopidogrel" became "Clopidogrel (for anticoagulation)", and a medicine
  still being taken was stopped today. A medicine that was refused or only advised is not entered as given.
- The scores below count only the fields they expect, so an invented extra value does not show in them.
  `npm run ai:trace-answers` reads the finished conversations with rules of its own, lists every stored value that
  nobody typed, and fails when there is one.
- "Not known" to "which medicine is suspected" loses no medicine (20 December 2026). Each one without a place in the
  report is entered as suspected, with one note under "Review required" that it is not known which one it was; regular
  medicines and those given for the reaction keep their place. With more than two, their details are not asked one by
  one and stay visible as missing (2 questions left for a prescription with 7 medicines, instead of 3 or 4 for each).
  When the reporter names the cause later, the others become other medicines. "Not
  paracetamol" and "none of these" are read by fixed rules, and a medicine ruled out is not offered again. Before,
  the first photo's medicine stayed as the suspected one and the others were gone, with nothing said.
- A typed "yes" to "was it given again, and did the reaction come back" is asked once more, because it answers only the
  first half; given twice, it is kept as "effect not known", marked to check. "No treatment" says nothing about history.
- A first answer with everything in it ("A.K. 24 M, nose bleed after Flutifer nasal spray, started 3 days ago"):
  the patient part is read by the fixed reader (the model had said female) and the reaction is kept.
- "Baby P.D., 8 months old girl" is initials P.D., 8 months. "In October 2026" is the month, not a day.

The fixes were found on these 12 conversations, so 168/168 overstates how well new phrasing is read. A second set,
`samples/chat-answers-new.json` (8 conversations: a death, pregnancy, a child, long sentences, little known, a
shorthand ward note, "for 2 weeks", a regular medicine), was written after those fixes and run with
`-- --file=samples/chat-answers-new.json`:

| Second set | Fields right | Questions not expected | Asked again |
|---|---|---|---|
| First run, before any change for it | 117/124 | 2 | 4 |
| After the fixes below (30 November 2026) | 124/124 | 0 | 2 |
| After the last two (same day; first 12 still 168/168) | 124/124 | 0 | 0 |

The first 12 stayed at 168/168 throughout. Fixed from the second set: "unknown" for the outcome is not known again
(the "not applicable" change had broken it); "not restarted" is not reintroduced; "Master R.V." is a boy; "for 2
weeks" started about two weeks ago; pregnancy, allergy, liver and kidney are ticked from the history text (once, so
a box the reporter clears stays clear; alcohol is left to the reporter); a shorthand first note keeps its history,
reaction, date and suspected medicine; "Iron sucrose injection" keeps "Iron"; and a medicine's details written the
usual way ("40 mg once daily at night by mouth, started on 3rd October 2026, for high cholesterol") are read by a
fixed reader whenever the AI reading misses or misquotes them, and a suspected medicine the AI quoted wrongly is
taken as the reporter wrote it (the two answers asked again had these causes).

Live run of 20 December 2026, after the readings were held to the reporter's words: 168/168 and 124/124, no question
that was not expected, none asked again, about 8 s per answer; four whole reports with photos 82/82 with nothing wrong
shown as certain. `npm run ai:trace-answers` had found 13 values nobody typed in these 20 conversations before; after,
none (it lists "twice daily" for a typed "twice a day"). That run was made before the last corrections of the same day;
the final code was scored on its saved replies, with the same results. The conversations were known while the rules were written, so
new phrasing will be read less well. The test takes "today" when each conversation ends, so a run past midnight
scores relative dates as the app saw them.

## Practical limits

Narrative numeric/date checks are heuristics and do not prove semantic correctness; matching numbers can still be
attached to the wrong medicine or event. Human verification remains necessary. Consistency checking uses recorded
extraction facts rather than independently reading every uploaded file, so unextracted documents must first be read
with AI. The AI performs no causality assessment, treatment decisions, signatures, official identifiers or external
submission. Fixed completeness rules and institutional review still govern the report workflow.
