# Testing the finished app on this PC

Everything runs on this laptop: the database, the AI models and the app. Nothing goes to a paid service or to the
hosted Supabase project. Use only fictional or test data.

## Once: check `.env`

Change these lines in `.env` (edit it yourself; the values below are not secret). Keep your other lines as they are.

| Setting | Set it to | Why |
|---|---|---|
| `DATABASE_URL` | `postgresql://adr:adr_dev_password@127.0.0.1:54330/adr_reporter` | the local database, not the hosted one |
| `OLLAMA_MODEL` | `qwen3-vl:8b-instruct` | the tested reader. `.env` has this key twice (`gemma4:31b` and `qwen3-vl:2b-instruct`); the last one wins, so delete both and keep one line |
| `OLLAMA_CHAT_MODEL` | `qwen3:4b` | `.env` has `qwen3:4`, which is not a model, so chat answers would fail |
| `OLLAMA_TEXT_MODEL` | `adr-structurer:v2` | already right |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | already right |
| `PACK_DETECTOR_URL` | `http://127.0.0.1:11500` | already right |
| `OLLAMA_NUM_CTX` | `8192` | already right |
| `OLLAMA_TIMEOUT_MS` | `900000` | add it: a pack photo takes up to about 7 minutes on this GPU |
| `AI_TOTAL_TIMEOUT_MS` | `1500000` | add it, for the same reason |
| `OLLAMA_API_KEY` | empty | `.env` has it twice, and the last one is already empty; delete the first line |

Put `DATABASE_URL` back to the hosted value only when you deploy, never while testing.

## Each time: start four things

Open four terminals in this folder (`C:\Users\sriva\Desktop\ADR-Reporter`). Ollama must be running too (it starts
with Windows; its icon is in the tray).

1. **Database**: `npm run db:local`. Wait for "Local database ready". The demo accounts are already loaded.
2. **Pack helper**: finds the batch and expiry block on a strip so it is read close up, and reads the printed text
   with a second, independent engine to check the AI. It should start with "with the text check"; if it says
   "without", run `.venv-ml\Scripts\python.exe -m pip install rapidocr==3.10.1 onnxruntime==1.32.0` once.
   ```
   .venv-ml\Scripts\python.exe -u ml\detector\serve.py --model ml\runs\detector\20261128-195650\model.pt
   ```
   Check it at <http://127.0.0.1:11500/health>: it shows `{"ok": true, "text": true}`.
3. **API**: `npm run dev:api`. It listens on <http://localhost:8000/api>.
4. **Website**: `npm run dev`, then open <http://localhost:3000>.

Sign in as `pharmacist@demo.test` with the password `AdrDemo#2026`. Reviewer accounts are listed on the login page.

Close the terminals (Ctrl+C) to stop everything.

## What to try

- Start a report and photograph a medicine box, a strip and a cover, front and back. The first photo takes longer
  while the reader loads (1 to 7 minutes per photo on this 4 GB GPU).
- Answer the assistant in your own words: the patient, the reaction and when it began, the suspected medicine, what
  was done, the outcome. It should not ask again for anything you already said.
- Check the final confirmation. Values the reader was not sure of are marked for checking. A photo it cannot read
  reliably is refused with a request to retake it.

## Known limits

- 4 of the 50 test boxes are named wrong or not at all: Acretin (read "ACRETTINO"), Visceralgine ("VISERALGINE"),
  Mupirax ("GLOBAL NAPI", marked for checking) and Megamox (no name).
- On the 58 test strips, 1 expiry was not found and 3 batches were a character off; all of these were marked for
  checking or left blank.
- On your handwritten Flutifer prescription, the nasal spray line is missed.
- A misreading the reader makes the same way twice is not caught. This is why every value is shown at the final
  confirmation.

Send me any photo or conversation that goes wrong; each one becomes a test.
