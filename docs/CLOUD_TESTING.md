# Test the whole app in the cloud

Free services only, and fictional data only: free services give no agreement for patient data, and the demo password
is public.

| Part | Where it runs | When it is on |
|---|---|---|
| Website | Cloudflare Pages, built from GitHub at every push | always |
| API and database | Supabase | always |
| Our AI models | a private Kaggle notebook with two T4 graphics cards | only while the notebook runs: up to 12 hours a session, about 30 hours a week |

```
phone or laptop -> website (Cloudflare) -> API (Supabase) -> tunnel with access key -> Kaggle: photo reader,
                                                                                       structurer, chat model, pack helper
```

## Your steps (short)

Everything else is done by `deploy\kaggle\setup-cloud.ps1` and the notebook. Keys and passwords stay with you: the
script asks for them in the window and never shows or saves them. The branch to use is `claude/kaggle-pdf-checker`:
it holds the app Codex reviewed on 31 December (0cb5ef8), four repairs to it made by Claude after that review
(c5ed6e3: Codex has not retested them), and the cloud files.

1. **Kaggle:** in Settings, verify your phone number.
2. **Kaggle:** Datasets > New Dataset, upload `Desktop\ADR-Kaggle\adr-reader-models.zip`, name it
   `adr-reader-models`, keep it Private.
3. **Laptop:** run the Supabase backup again (part B) and wait for `BACKUP CHECKED`: a new API version goes online in
   step 4.
4. **Laptop:** in the project folder, get the branch into a folder of its own, so work in progress there is not
   touched, and run the script from it:

   ```powershell
   git fetch origin; git worktree add -B claude/kaggle-pdf-checker ..\ADR-Cloud origin/claude/kaggle-pdf-checker
   powershell -ExecutionPolicy Bypass -File ..\ADR-Cloud\deploy\kaggle\setup-cloud.ps1
   ```

   Paste the access key
   that is already in Supabase (`OLLAMA_API_KEY`) when it asks; Kaggle's secret `MODEL_SERVER_TOKEN` must be the same
   key. Sign in to Cloudflare and Supabase when the browser opens. At the end the notebook cell is on the clipboard.
5. **Kaggle:** Code > New Notebook: GPU T4 x2, Internet On, Add Input > `adr-reader-models`, tick the secret
   `MODEL_SERVER_TOKEN`, paste the cell, then Save Version > Save & Run All. Stop it in Kaggle after each test.

**Already ran the script with an earlier version of the branch?** Only the API is new. In the project folder:

```powershell
git -C ..\ADR-Cloud pull --ff-only
Set-Location ..\ADR-Cloud; npx --yes supabase@2.106.0 functions deploy api --project-ref keoojymdmpnrwlmngaro --no-verify-jwt --use-api
```

The front door, the Supabase secrets and the notebook cell stay as they are.

**If the Kaggle run stays queued** (Kaggle's free T4s have had queues of 40 hours and more since 2 December), leave it
queued and see part G: the same reader on a rented GPU, from a browser, with no laptop.

The address never changes: the script makes a free Cloudflare Worker (the "front door", a workers.dev address on your
Cloudflare account), and the notebook tells it its new temporary address at every start. Supabase keeps the front
door's address, so nothing is set again before a test.

The sections below say what the script and notebook do, for when something needs to be done by hand.

Every command is for PowerShell, in the project folder:

```powershell
Set-Location "$HOME\Desktop\ADR-Reporter"
```

## A. Kaggle (changes nothing in Supabase, so it can be done first)

1. On kaggle.com, open **Settings** and verify your phone number. Graphics cards and internet need it.
2. **Datasets > New Dataset.** Upload `adr-reader-models.zip`, name it `adr-reader-models` and keep it **Private**.
   Kaggle unpacks it. It holds the trained structurer (`.gguf` and `Modelfile`), `detector/model.pt`,
   `detector/result.json`, `adr_kaggle_reader.py` and `Caddyfile.kaggle`.
3. Make the access key. This puts it on the clipboard without showing it. Save it in a password manager.

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) | Set-Clipboard
   ```

4. **Code > New Notebook.** In the panel on the right: **Accelerator: GPU T4 x2**, **Internet: On**, and
   **Add Input >** your dataset. The notebook stays private.
5. **Add-ons > Secrets:** add `MODEL_SERVER_TOKEN` with the key from step 3 and tick it for this notebook.
6. Put the cell from `setup-cloud.ps1` in the only cell (it takes the newest script from GitHub, so the dataset
   needs no new upload when the script changes). By hand, with `<front door>` from the script:

   ```
   BRANCH = "<the branch you test>"
   !curl -fsSL "https://raw.githubusercontent.com/batoredev/adr-reporter/{BRANCH}/deploy/kaggle/adr_kaggle_reader.py" -o /tmp/adr_kaggle_reader.py
   !ADR_BRANCH="{BRANCH}" ADR_FRONT_DOOR="<front door>" python -u /tmp/adr_kaggle_reader.py
   ```

7. Wait for `READY`. Every start downloads about 12 GB. The log shows `front door told the new address: 204`,
   `through the front door: 200` and `PDF checker: ... with key 204 1`. Without a front door it shows the values for
   part C, step 4 instead.

With the editor open you see the log under the cell. For a longer test use **Save Version > Save & Run All**: it goes on
with the browser closed, and its log is under **View Active Events**. Run only one of the two at a time.

**With a domain of your own in Cloudflare** the address never changes: create a tunnel whose public hostname points at
`http://localhost:8080` and add its token as the Kaggle secret `CF_TUNNEL_TOKEN` (see `deploy/kaggle/README.md`).

## B. Back up Supabase first

Nothing in part C may be done before the backup says **BACKUP CHECKED**. Also keep a copy of the API that runs now:

```powershell
npx supabase@2.106.0 login
New-Item -ItemType Directory -Force "$HOME\Desktop\ADR-Backup\api-before" | Out-Null
npx supabase@2.106.0 functions download api --project-ref keoojymdmpnrwlmngaro --use-api --workdir "$HOME\Desktop\ADR-Backup\api-before"
```

## C. Supabase

1. **See what the database has.** In **SQL Editor > New query**, run this. It only reads.

   ```sql
   SELECT migration_name, finished_at FROM "_prisma_migrations" ORDER BY started_at;
   ```

   `202610310001_chat_reporting` must be there. When `202611260001_learning_examples` is missing, paste the whole of
   `supabase/migrations/009_learning_examples.sql` into a new query and run it. It adds one empty table. Do not run
   001 to 006 again on a project that has data.
2. **Settings.** Create the private file (Git ignores it), fill in your key, and save:

   ```powershell
   notepad supabase\.env.kaggle
   ```

   ```
   DEMO_MODE=true
   AI_PROVIDER=ollama
   LEARN_FROM_REPORTS=off
   OLLAMA_API_KEY=<the access key from part A, step 3>
   OLLAMA_MODEL=qwen3-vl:2b-instruct
   OLLAMA_AGREEMENT_LOW=0.7
   OLLAMA_TEXT_MODEL=adr-structurer:v2
   OLLAMA_CHAT_MODEL=qwen3:4b
   OLLAMA_NUM_CTX=8192
   OLLAMA_TIMEOUT_MS=130000
   AI_READS_ACROSS_SERVERS=2
   OLLAMA_BASE_URL=<front door>
   PACK_DETECTOR_URL=<front door>/detector
   PDF_INSPECTOR_URL=<front door>/inspect
   PDF_INSPECTOR_TOKEN=<the same access key>
   ```

   ```powershell
   npx supabase@2.106.0 secrets set --env-file supabase/.env.kaggle --project-ref keoojymdmpnrwlmngaro
   ```

   `DEMO_MODE=true` is needed: the current version refuses the demo accounts without it.
3. **Put the current API online:**

   ```powershell
   npx supabase@2.106.0 functions deploy api --project-ref keoojymdmpnrwlmngaro --no-verify-jwt --use-api
   ```

4. **Only without a front door: connect it to the notebook**, with the address from the Kaggle log, at every start.
   A changed secret works at once, without a new deploy. Add `"PDF_INSPECTOR_URL=$a/inspect"` for PDF uploads.

   ```powershell
   $a = "https://<the address from the log>.trycloudflare.com"
   npx supabase@2.106.0 secrets set "OLLAMA_BASE_URL=$a" "PACK_DETECTOR_URL=$a/detector" --project-ref keoojymdmpnrwlmngaro
   Invoke-RestMethod "https://keoojymdmpnrwlmngaro.supabase.co/functions/v1/api/health/reader"
   ```

   It should say `reader: ok` and `helper: ok`. PowerShell shows every other answer as an error with the reason in it.

   | Answer | Meaning |
   |---|---|
   | `404 Not found` | the old API is still online: repeat step 3 |
   | `off` | `AI_PROVIDER` or `OLLAMA_BASE_URL` is not set |
   | `unauthorised` | the key in Supabase and the key in Kaggle differ |
   | `unreachable` | the notebook has stopped or has a new address |
   | `model-missing` | the notebook is still loading, or a model name is misspelt |
   | `helper: down` | photos are still read, but batch and expiry less well |

## D. GitHub and the website

Cloudflare builds every pushed branch by itself. The test version of branch `claude/kaggle-pdf-checker` is at
<https://claude-kaggle-pdf-checker.adr-reporter.pages.dev> (the reviewed app plus the cloud files; branch
`claude/pack-prescription-death-checks` is at <https://claude-pack-prescription-dea.adr-reporter.pages.dev>). The main address keeps the older version until the branch
is merged, and the older website does not fit the new API, so use only the test address after part C.

## E. Test

Sign in as `pharmacist@demo.test` to report and as `hod@demo.test` to review. The password for the demo accounts is
in the main README.

1. A typed report without photos.
2. One typed prescription, then one medicine strip, then the front and back of one box.
3. A whole round: submit, return, submit again, approve, download the PDF.
4. Two photos at once from two browser windows.

Write down the time from upload to filled fields. A reading is stopped after 140 seconds. If the small reader stays well
below that, try the more accurate one, which the notebook loads too:

```powershell
npx supabase@2.106.0 secrets set "OLLAMA_MODEL=qwen3-vl:8b-instruct" "OLLAMA_AGREEMENT_LOW=0.5" --project-ref keoojymdmpnrwlmngaro
```

PDF uploads are checked by the PDF checker in the notebook (`deploy/pdf-inspector`, run without Docker). While the
notebook is off, PDF uploads are refused; photos wait in the queue and the finished report PDFs still work.

## F. Stop, or go back

- After each test, stop the notebook in Kaggle so that it uses no more hours, and switch reading off:

  ```powershell
  npx supabase@2.106.0 secrets set "AI_PROVIDER=none" --project-ref keoojymdmpnrwlmngaro
  ```

  The form goes on working. Before the next test set it to `ollama` again.
- To go back to the API from before, deploy the copy from part B:

  ```powershell
  npx supabase@2.106.0 functions deploy api --project-ref keoojymdmpnrwlmngaro --no-verify-jwt --use-api --workdir "$HOME\Desktop\ADR-Backup\api-before"
  ```

## G. If Kaggle stays queued: the same reader on a rented GPU

A Kaggle notebook without a GPU is no way round the queue: a photo on four processor cores would take longer than the
140 second limit (an estimate; the 2B reader took 6 to 39 seconds a photo on the laptop's RTX 3050). The free GPUs
elsewhere do not fit: Colab's free plan does not allow serving a web service, and Lightning AI's free plan has had no
GPU since mid-December 2026.

So, only if Srinivaas agrees to pay: Jarvislabs (India), an NVIDIA L4 with 24 GB, ₹41.31 an hour on its India price
page on 31 December 2026, plus tax (with 18% GST, about ₹49 an hour), billed by the second. Credits from ₹500 by an
Indian card. A paused machine is billed for its storage only; a deleted one costs nothing more. Check the price on the
page before renting: it changes.

Nothing in Supabase or the front door changes. The machine needs the private Kaggle dataset `adr-reader-models` (part
A, step 2) to have finished uploading, because it takes the trained models from there.

1. **Kaggle:** Settings > API > Generate New Token. Copy the token (the script asks for it and does not keep it).
2. **Kaggle:** open the notebook and copy the front door address from its cell (`ADR_FRONT_DOOR="https://..."`).
3. **Jarvislabs:** sign up, add credits, start an instance with the PyTorch template on one L4, then open JupyterLab >
   File > New > Terminal and paste, with the front door address:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/batoredev/adr-reporter/claude/kaggle-pdf-checker/deploy/kaggle/adr_kaggle_reader.py -o adr_reader.py
   ADR_FRONT_DOOR="https://adr-reader.<name>.workers.dev" python3 adr_reader.py
   ```

   It asks for the access key (the same as Kaggle's `MODEL_SERVER_TOKEN`) and the Kaggle token, without showing them.
   After about 15 to 20 minutes (an estimate) it says `READY` and `through the front door: 200`. The terminal runs on
   the machine, so closing the browser should not stop it; check that once.
4. **After each test:** in Jarvislabs, Pause the instance (storage only, so the next start is quicker) or Delete it
   (nothing more is billed; the next start downloads everything again).

**Two readers at once.** The queued Kaggle run can start at any hour, for instance at night while the rented machine
runs. The reader that starts last takes the front door, about 15 minutes after it starts. Each reader checks the front
door every five minutes and takes it back when the reader in use has stopped, so nothing has to be set by hand. A
Kaggle run stops by itself after 11.5 hours and uses about 11.5 of the roughly 30 GPU hours Kaggle gives a week.
While no reader runs, typed reports, reviews and PDFs work, and photos wait.

Switching reading off and on (part F) can be done in a browser too: Supabase dashboard > Edge Functions > Secrets,
`AI_PROVIDER` set to `none` or `ollama`.
