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
6. Put this in the only cell and run it:

   ```
   !python -u "$(find -L /kaggle/input -name adr_kaggle_reader.py | head -1)"
   ```

7. Wait for `READY`. Every start downloads about 12 GB. Before `READY` the log shows the two values for part C,
   step 4.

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
   ```

   ```powershell
   npx supabase@2.106.0 secrets set --env-file supabase/.env.kaggle --project-ref keoojymdmpnrwlmngaro
   ```

   `DEMO_MODE=true` is needed: the current version refuses the demo accounts without it.
3. **Put the current API online:**

   ```powershell
   npx supabase@2.106.0 functions deploy api --project-ref keoojymdmpnrwlmngaro --no-verify-jwt --use-api
   ```

4. **Connect it to the notebook**, with the address from the Kaggle log. This is the only step to repeat each time the
   notebook starts. A changed secret works at once, without a new deploy.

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

Cloudflare builds every pushed branch by itself. The test version of branch `claude/pack-prescription-death-checks` is at
<https://claude-pack-prescription-dea.adr-reporter.pages.dev>. The main address keeps the older version until the branch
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

PDF uploads are refused in this set-up, because the PDF checking service (`deploy/pdf-inspector`) is not part of it.
Photos (JPG, PNG) work, and so do the finished report PDFs.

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
