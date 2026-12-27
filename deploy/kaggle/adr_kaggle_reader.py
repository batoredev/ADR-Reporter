"""ADR Reporter photo reader on a Kaggle notebook (GPU T4 x2), reached through a fixed Cloudflare Tunnel address.

Run it as the only cell of a private Kaggle notebook with: Accelerator "GPU T4 x2", Internet on, the private dataset
with the model files added, and two Kaggle secrets attached (Add-ons > Secrets):
    CF_TUNNEL_TOKEN      the token of the Cloudflare tunnel whose public hostname points at http://localhost:8080
    MODEL_SERVER_TOKEN   the access key; the same value goes in Supabase as OLLAMA_API_KEY
Use "Save Version > Save & Run All" for the demo: the run keeps going with the browser closed, up to Kaggle's limit.

Nothing secret is printed or written under /kaggle/working (Kaggle keeps that folder as the run's output).
"""

import json
import os
import pathlib
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request

OLLAMA_VERSION = "0.40.17"  # the version the reader was tested with (deploy/model-server/docker-compose.yml)
CADDY_VERSION = "2.8.4"
REPO = "https://github.com/batoredev/adr-reporter"
REPO_BRANCH = os.environ.get("ADR_BRANCH", "claude/compassionate-wright-7bah72")
READER_MODELS = os.environ.get("ADR_READER_MODELS", "qwen3-vl:2b-instruct,qwen3-vl:8b-instruct").split(",")
CHAT_MODEL = "qwen3:4b"
KEEP_HOURS = float(os.environ.get("ADR_KEEP_HOURS", "11.5"))  # Kaggle stops a GPU session at 12 hours

WORK = pathlib.Path("/tmp/adr-reader")
LOGS = WORK / "logs"
WORK.mkdir(parents=True, exist_ok=True)
LOGS.mkdir(exist_ok=True)
procs = {}


def say(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def run(cmd, **kw):
    say("$ " + (cmd if isinstance(cmd, str) else " ".join(cmd)))
    subprocess.run(cmd, check=True, shell=isinstance(cmd, str), **kw)


def secret(name):
    from kaggle_secrets import UserSecretsClient

    value = UserSecretsClient().get_secret(name)
    if not value:
        sys.exit(f"Kaggle secret {name} is missing: attach it under Add-ons > Secrets.")
    return value.strip()


def start(name, cmd, env=None):
    log = open(LOGS / f"{name}.log", "ab")
    procs[name] = (cmd, env, subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT, env={**os.environ, **(env or {})}))
    say(f"started {name}")


def wait_http(url, headers=None, tries=90):
    for _ in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=5) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, b""
        except Exception:
            time.sleep(2)
    raise RuntimeError(f"{url} did not answer")


def model_dir():
    """The private dataset folder that holds Modelfile, the structurer .gguf and detector/model.pt + result.json."""
    for modelfile in pathlib.Path("/kaggle/input").rglob("Modelfile"):
        d = modelfile.parent
        if list(d.glob("*.gguf")) and (d / "detector" / "model.pt").exists():
            return d
    sys.exit("Model files not found: add the private dataset (Modelfile, *.gguf, detector/model.pt, detector/result.json).")


def download(url, dest):
    say(f"download {url}")
    urllib.request.urlretrieve(url, dest)
    return dest


def main():
    tunnel_token = secret("CF_TUNNEL_TOKEN")
    access_key = secret("MODEL_SERVER_TOKEN")
    models = model_dir()
    run("nvidia-smi --query-gpu=index,name,memory.total --format=csv")

    # 1. Ollama, pinned, listening on loopback only.
    if not shutil.which("ollama"):
        run(f"curl -fsSL https://ollama.com/install.sh | OLLAMA_VERSION={OLLAMA_VERSION} sh")
    start("ollama", ["ollama", "serve"], {
        "OLLAMA_HOST": "127.0.0.1:11434", "OLLAMA_KEEP_ALIVE": "24h", "OLLAMA_MAX_LOADED_MODELS": "3",
        "OLLAMA_NUM_PARALLEL": "2",
    })
    wait_http("http://127.0.0.1:11434/api/version")

    # 2. The pack helper, on the second T4 so the first stays with the reader.
    run([sys.executable, "-m", "pip", "install", "-q", "rapidocr==3.10.1", "onnxruntime==1.32.0"])
    repo = WORK / "repo"
    if not repo.exists():
        run(["git", "clone", "--depth", "1", "-b", REPO_BRANCH, REPO, str(repo)])
    start("helper", [sys.executable, str(repo / "ml/detector/serve.py"), "--model", str(models / "detector/model.pt"),
                     "--host", "127.0.0.1", "--port", "11500"], {"CUDA_VISIBLE_DEVICES": "1"})

    # 3. Models: the readers and chat model from Ollama's library, the trained structurer from the dataset.
    for name in READER_MODELS + [CHAT_MODEL]:
        run(["ollama", "pull", name.strip()])
    gguf = next(models.glob("*.gguf"))
    lines = (models / "Modelfile").read_text(encoding="utf-8").splitlines()
    fixed = [f"FROM {gguf}" if l.strip().upper().startswith("FROM ") else l for l in lines]
    (WORK / "Modelfile").write_text("\n".join(fixed) + "\n", encoding="utf-8")
    run(["ollama", "create", "adr-structurer:v2", "-f", str(WORK / "Modelfile")])

    # 4. The gateway: access key required, reading requests only.
    caddy = WORK / "caddy"
    if not caddy.exists():
        tgz = download(f"https://github.com/caddyserver/caddy/releases/download/v{CADDY_VERSION}/"
                       f"caddy_{CADDY_VERSION}_linux_amd64.tar.gz", WORK / "caddy.tgz")
        with tarfile.open(tgz) as t:
            t.extract("caddy", WORK)
        caddy.chmod(0o755)
    here = globals().get("__file__")
    caddyfile = pathlib.Path(here).with_name("Caddyfile.kaggle") if here else pathlib.Path("/nonexistent")
    if not caddyfile.exists():
        caddyfile = next(pathlib.Path("/kaggle/input").rglob("Caddyfile.kaggle"), None)
    if caddyfile is None:
        sys.exit("Caddyfile.kaggle not found: put it in the private dataset next to this script.")
    start("gateway", [str(caddy), "run", "--config", str(caddyfile), "--adapter", "caddyfile"],
          {"MODEL_SERVER_TOKEN": access_key})

    # 5. The tunnel: the fixed public hostname set in Cloudflare points at http://localhost:8080.
    cloudflared = WORK / "cloudflared"
    if not cloudflared.exists():
        download("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64", cloudflared)
        cloudflared.chmod(0o755)
    start("tunnel", [str(cloudflared), "tunnel", "--no-autoupdate", "run"], {"TUNNEL_TOKEN": tunnel_token})

    # 6. Checks through the gateway, and load every model once so the first real photo is not slow.
    auth = {"Authorization": f"Bearer {access_key}"}
    say(f"gateway without key: {wait_http('http://127.0.0.1:8080/api/tags')[0]} (want 401)")
    say(f"gateway admin path: {wait_http('http://127.0.0.1:8080/api/pull', auth)[0]} (want 404)")
    status, body = wait_http("http://127.0.0.1:8080/api/tags", auth)
    say(f"models: {status} {[m['name'] for m in json.loads(body or b'{}').get('models', [])]}")
    say(f"helper: {wait_http('http://127.0.0.1:8080/detector/health', auth)}")
    for name in READER_MODELS[:1] + ["adr-structurer:v2", CHAT_MODEL]:
        req = urllib.request.Request("http://127.0.0.1:11434/api/chat", data=json.dumps({
            "model": name.strip(), "stream": False, "keep_alive": "24h",
            "messages": [{"role": "user", "content": "ok"}], "options": {"num_predict": 1}}).encode())
        t = time.time()
        urllib.request.urlopen(req, timeout=600).read()
        say(f"warmed {name} in {time.time() - t:.0f} s")
    say("READY. Check from outside: https://<your hostname>/api/tags with the access key.")

    # 7. Stay up, restart anything that stops, until the session limit is near.
    end = time.time() + KEEP_HOURS * 3600
    while time.time() < end:
        time.sleep(300)
        for name, (cmd, env, p) in list(procs.items()):
            if p.poll() is not None:
                say(f"{name} stopped (exit {p.returncode}); restarting")
                start(name, cmd, env)
        say("alive: " + ", ".join(f"{n}={'up' if p.poll() is None else 'down'}" for n, (_, _, p) in procs.items()))


if __name__ == "__main__":
    main()
