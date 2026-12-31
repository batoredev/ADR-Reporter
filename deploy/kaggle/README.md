# ADR Reporter photo reader on Kaggle (for the Jan 5 showing)

The Kaggle version of `deploy/model-server`: Ollama (photo reader, trained structurer, chat model), the pack helper and
the access-key gateway, reached through a Cloudflare Tunnel address. Fictional data only.
Not yet run on Kaggle: the first run is the test. The script itself was run in a Linux container with stand-in models.

The whole cloud test, step by step (Kaggle, Supabase, website): [docs/CLOUD_TESTING.md](../../docs/CLOUD_TESTING.md).

Without a domain of your own, leave out `CF_TUNNEL_TOKEN`: the script then uses a free temporary address that is new at
every start, and tells the front door (`front-door/`, a free Cloudflare Worker on a workers.dev address) about it, so
Supabase keeps one address. `setup-cloud.ps1` makes the front door and sets Supabase. Without `ADR_FRONT_DOOR` the log
shows the values to set in Supabase at every start instead.

The same script runs on a rented Linux machine with an NVIDIA GPU (docs/CLOUD_TESTING.md, part G): it then asks for
the access key and a Kaggle API token, and downloads the model files from the same private dataset. When more than
one reader runs, the newest takes the front door, and each one takes it back within about five minutes when the reader
in use stops.

The notebook also runs the PDF checker (`deploy/pdf-inspector`) without Docker: Node 24 from nodejs.org (checked against
its published sums), `pdf-lib` and `esbuild` at the versions in package-lock.json, on 127.0.0.1:8327, reached at
`/inspect` through the gateway, with its own key check. It uses `PDF_INSPECTOR_TOKEN` when that Kaggle secret is
attached, else the access key. The Docker set-up's memory limit for the whole container and its block on outgoing
traffic do not apply on Kaggle; the 128 MB limit and 8 second limit per file do.

## Once: Cloudflare, only with a domain of your own (Srinivaas)

1. Zero Trust > Networks > Tunnels > Create a tunnel (cloudflared), name it `adr-reader`. Copy its token.
2. Public hostname: a subdomain such as `models.<your domain>` -> service `http://localhost:8080`.
3. Make sure no bot challenge or WAF rule blocks server-to-server requests to that hostname (the Edge Function is not
   a browser).

## Once: Kaggle (Srinivaas)

1. Verify your phone in Kaggle settings (GPU and internet need it).
2. New PRIVATE dataset, for example `adr-reader-models`, holding:
   `adr-structurer-v2-q8_0.gguf`, `Modelfile` (from ml/runs/structurer/20261127-001542),
   `detector/model.pt`, `detector/result.json` (tested run 20261128-195650), and this folder's
   `adr_kaggle_reader.py` and `Caddyfile.kaggle`. Never make it public.
3. New PRIVATE notebook: Accelerator GPU T4 x2, Internet on, add the dataset, and under Add-ons > Secrets add
   `MODEL_SERVER_TOKEN` (make it with `openssl rand -hex 32`) and, with your own domain, `CF_TUNNEL_TOKEN`.
4. One cell: the one `setup-cloud.ps1` puts on the clipboard (it fetches this script from GitHub, branch `ADR_BRANCH`,
   and sets `ADR_FRONT_DOOR`). The dataset's own copy of the script still works with
   `!python -u "$(find -L /kaggle/input -name adr_kaggle_reader.py | head -1)"`.

## Each showing

Save Version > Save & Run All at least 45 minutes before. The log ends with READY and lists the models. It stays up
for 11.5 hours (ADR_KEEP_HOURS) and restarts any part that stops.

## Supabase secrets (once with your own domain; otherwise the address changes at every start)

```
AI_PROVIDER=ollama
LEARN_FROM_REPORTS=off
OLLAMA_BASE_URL=https://models.<your domain>
OLLAMA_API_KEY=<MODEL_SERVER_TOKEN>
OLLAMA_MODEL=qwen3-vl:2b-instruct        # or qwen3-vl:8b-instruct if it times under the limit
OLLAMA_TEXT_MODEL=adr-structurer:v2
OLLAMA_CHAT_MODEL=qwen3:4b
OLLAMA_NUM_CTX=8192
OLLAMA_TIMEOUT_MS=130000
PACK_DETECTOR_URL=https://models.<your domain>/detector
AI_READS_ACROSS_SERVERS=2               # pages read at once across every copy of the API
```

## Checks from outside

```
curl -s -H "Authorization: Bearer $TOKEN" https://models.<domain>/api/tags          # lists the models
curl -s -H "Authorization: Bearer $TOKEN" https://models.<domain>/detector/health   # {"ok": true, ...}
curl -s -o /dev/null -w '%{http_code}\n' https://models.<domain>/api/tags            # 401
```

Then from the app's side: `GET <API URL>/health/reader` answers 200 with `reader: ok` and `helper: ok`, and 503
otherwise (`unreachable`, `unauthorised`, `model-missing`, `down`, or `off` when no reader is configured). Point a
free uptime monitor at it during the demo days.

## Laptop stand-in

If Kaggle refuses a GPU, run Ollama, the helper, Caddy with this Caddyfile and
`cloudflared tunnel run --token <same token>` on the laptop: the same address then reaches the laptop.
Stop the Kaggle run first so only one side serves the tunnel.

## Not covered yet

Timing of the 8B reader against the 140 s limit; a run on Kaggle itself of the PDF checker and the front door.
