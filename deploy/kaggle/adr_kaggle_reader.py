"""ADR Reporter photo reader on a Kaggle notebook (GPU T4 x2), reached through a Cloudflare Tunnel address.

Run it as the only cell of a private Kaggle notebook with: Accelerator "GPU T4 x2", Internet on, the private dataset
with the model files added, and these Kaggle secrets attached (Add-ons > Secrets):
    MODEL_SERVER_TOKEN   the access key; the same value goes in Supabase as OLLAMA_API_KEY
    PDF_INSPECTOR_TOKEN  optional: a separate key for the PDF checker; without it the access key is used for it too
    CF_TUNNEL_TOKEN      only with a domain of your own: the token of the Cloudflare tunnel whose public hostname points
                         at http://localhost:8080. Without it a free temporary address is used, new at every start.
With ADR_FRONT_DOOR set to the front door's workers.dev address (deploy/kaggle/front-door), the script tells the front
door the new temporary address at every start, so Supabase keeps one address. Without it the log shows the values to
put in Supabase each time.
Use "Save Version > Save & Run All" for the demo: the run keeps going with the browser closed, up to Kaggle's limit.

Nothing secret is printed or written under /kaggle/working (Kaggle keeps that folder as the run's output).

The same script runs on a rented Linux machine with an NVIDIA GPU (docs/CLOUD_TESTING.md, part E), started from its
terminal or a Jupyter cell with %run. It then asks for the access key, and takes the model files from the same private
Kaggle dataset with a Kaggle API token (or from ADR_MODEL_DIR). Nothing typed is shown or kept.

Several readers can run at once (a queued Kaggle run that starts at night beside a rented machine): the newest takes the
front door when it starts, and every reader takes it back within about five minutes when the one in use stops.
"""

import getpass

import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request

OLLAMA_VERSION = "0.40.17"  # the version the reader was tested with (deploy/model-server/docker-compose.yml)
CADDY_VERSION = "2.8.4"
NODE_MAJOR = "24"  # the PDF checker's Node version (deploy/pdf-inspector/Dockerfile)
REPO = "https://github.com/batoredev/adr-reporter"
REPO_BRANCH = os.environ.get("ADR_BRANCH", "claude/kaggle-pdf-checker")
FRONT_DOOR = os.environ.get("ADR_FRONT_DOOR", "").strip().rstrip("/")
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


ON_KAGGLE = pathlib.Path("/kaggle/input").is_dir()
ASK = {
    "MODEL_SERVER_TOKEN": "Access key (the same as OLLAMA_API_KEY in Supabase; it is not shown): ",
    "KAGGLE_API_TOKEN": "Kaggle API token, for the private dataset adr-reader-models "
                        "(kaggle.com > Settings > API > Generate New Token; it is not shown): ",
}


def run(cmd, **kw):
    say("$ " + (cmd if isinstance(cmd, str) else " ".join(cmd)))
    subprocess.run(cmd, check=True, shell=isinstance(cmd, str), **kw)


def secret(name, required=True):
    """A Kaggle secret on Kaggle; elsewhere the environment, or a hidden question when someone is there to answer."""
    value = ""
    if ON_KAGGLE:
        from kaggle_secrets import UserSecretsClient

        try:
            value = (UserSecretsClient().get_secret(name) or "").strip()
        except Exception:  # Kaggle raises an error of its own for a secret that is missing or not attached
            value = ""
    else:
        value = os.environ.get(name, "").strip()
        # Only where the answer stays hidden: a terminal, or a notebook cell run with %run (Jupyter shows a password box).
        if not value and name in ASK and (sys.stdin.isatty() or "ipykernel" in sys.modules):
            try:
                value = getpass.getpass(ASK[name]).strip()
            except (EOFError, OSError):  # no one to ask, as in "!python" in a notebook cell
                value = ""
    if not value and required:
        where = "attach it under Add-ons > Secrets" if ON_KAGGLE else (
            "run the script in a terminal, or with %run in a notebook cell, so it can ask for it")
        sys.exit(f"{name} is missing: {where}.")
    return value


def root(cmd):
    """apt-get needs root; a rented machine may give a user with sudo instead."""
    if hasattr(os, "geteuid") and os.geteuid() != 0 and shutil.which("sudo"):
        return "sudo " + cmd
    return cmd


def gpus():
    """The NVIDIA GPUs this machine has (0 without a driver)."""
    try:
        out = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True, timeout=30).stdout
    except (OSError, subprocess.TimeoutExpired):
        return 0
    return sum(1 for line in out.splitlines() if line.startswith("GPU "))


def start(name, cmd, env=None, cwd=None):
    log = open(LOGS / f"{name}.log", "ab")
    procs[name] = (cmd, env, cwd, subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT, cwd=cwd,
                                                   env={**os.environ, **(env or {})}))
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


def temporary_address(log, start_at, access_key):
    """Waits for the free trycloudflare.com address in the tunnel's log, checks it from outside, tells the front door
    about it (or shows the values for Supabase without one) and returns it."""
    for _ in range(60):
        text = log.read_bytes()[start_at:].decode("utf-8", "replace") if log.exists() else ""
        found = re.findall(r"https://(?!api\.)[a-z0-9-]+\.trycloudflare\.com", text)
        if found:
            break
        time.sleep(2)
    else:
        say("NO ADDRESS: Cloudflare gave no temporary address. Stop the notebook and run it again.")
        return
    address = found[-1]
    if not FRONT_DOOR:
        say("PUT THESE VALUES IN SUPABASE (they change at every start):")
        print(f"    OLLAMA_BASE_URL    {address}\n    PACK_DETECTOR_URL  {address}/detector\n"
              f"    PDF_INSPECTOR_URL  {address}/inspect", flush=True)
    # Asking for a new name too early makes name servers remember for a while that it does not exist.
    headers = {"Authorization": f"Bearer {access_key}", "User-Agent": "adr-reader-check"}
    status = "no answer yet"
    for _ in range(9):
        time.sleep(20)
        try:
            with urllib.request.urlopen(urllib.request.Request(f"{address}/api/tags", headers=headers), timeout=10) as r:
                status = r.status
            break
        except urllib.error.HTTPError as e:
            status = e.code
        except Exception:
            pass
    say(f"address from outside: {status} (want 200; what counts is <API URL>/health/reader)")
    if FRONT_DOOR:
        tell_front_door(address, access_key)
    return address


def front_door_answers(access_key):
    """True when the front door reaches a working reader now, whichever reader that is."""
    req = urllib.request.Request(f"{FRONT_DOOR}/api/tags", headers={
        "Authorization": f"Bearer {access_key}", "User-Agent": "adr-reader-check"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status == 200
    except Exception:
        return False


def own_address_answers(address, access_key):
    req = urllib.request.Request(f"{address}/api/tags", headers={
        "Authorization": f"Bearer {access_key}", "User-Agent": "adr-reader-check"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status == 200
    except Exception:
        return False


def keep_front_door(address, access_key):
    """Takes the front door back when the reader it points at has stopped (a Kaggle run at its time limit, a rented
    machine switched off), as long as this one still answers. Two working readers never take it from each other."""
    if not (FRONT_DOOR and address) or front_door_answers(access_key):
        return
    if not own_address_answers(address, access_key):
        say("the front door has no working reader, and this one does not answer from outside either: "
            "the tunnel is being checked")
        return
    say("the front door had no working reader: this one takes it over")
    tell_front_door(address, access_key)


def tell_front_door(address, access_key):
    """Gives the front door the new address, then checks the whole way from outside through it."""
    headers = {"Authorization": f"Bearer {access_key}", "User-Agent": "adr-reader-check"}
    try:
        req = urllib.request.Request(f"{FRONT_DOOR}/_register", data=address.encode(), method="PUT",
                                     headers={**headers, "Content-Type": "text/plain"})
        with urllib.request.urlopen(req, timeout=15) as r:
            say(f"front door told the new address: {r.status} (want 204)")
    except urllib.error.HTTPError as e:
        say(f"FRONT DOOR REFUSED the address: {e.code} (401: its MODEL_SERVER_TOKEN differs from this notebook's)")
        return
    except Exception as e:
        say(f"FRONT DOOR NOT REACHED: {type(e).__name__}. Check ADR_FRONT_DOOR in the cell.")
        return
    # The front door's store can take up to a minute to show the new address everywhere.
    status = "no answer yet"
    for _ in range(12):
        time.sleep(10)
        try:
            with urllib.request.urlopen(urllib.request.Request(f"{FRONT_DOOR}/api/tags", headers=headers), timeout=10) as r:
                status = r.status
            break
        except urllib.error.HTTPError as e:
            status = e.code
        except Exception:
            pass
    say(f"through the front door: {status} (want 200)")


def node24():
    """Node 24 for the PDF checker, checked against nodejs.org's published sums."""
    home = WORK / "node"
    if (home / "bin" / "node").exists():
        return home / "bin"
    base = f"https://nodejs.org/dist/latest-v{NODE_MAJOR}.x/"
    sums = urllib.request.urlopen(base + "SHASUMS256.txt", timeout=30).read().decode()
    digest, name = next(line.split() for line in sums.splitlines() if line.endswith("-linux-x64.tar.xz"))
    archive = download(base + name, WORK / name)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        sys.exit("The Node download does not match nodejs.org's sum. Run the notebook again.")
    with tarfile.open(archive) as t:
        try:
            t.extractall(WORK, filter="data")
        except TypeError:  # a Python without extraction filters
            t.extractall(WORK)
    (WORK / name.removesuffix(".tar.xz")).rename(home)
    return home / "bin"


def pdf_inspector(repo, token):
    """The PDF checker (deploy/pdf-inspector, without Docker): built as its Dockerfile builds it, with the versions in
    the repository's package-lock.json, and listening on loopback only."""
    bin_dir = node24()
    work = WORK / "pdf-inspector"
    if not (work / "inspector.cjs").exists():
        work.mkdir(parents=True, exist_ok=True)
        lock = json.loads((repo / "package-lock.json").read_text(encoding="utf-8"))["packages"]
        pinned = {name: lock[f"node_modules/{name}"]["version"] for name in ("pdf-lib", "esbuild")}
        (work / "package.json").write_text(json.dumps({"private": True, "dependencies": pinned}), encoding="utf-8")
        env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}"}
        run(["npm", "install", "--no-audit", "--no-fund", "--ignore-scripts"], cwd=work, env=env)
        run([str(work / "node_modules/.bin/esbuild"), str(repo / "scripts/pdf-inspector.ts"), "--bundle",
             "--platform=node", f"--target=node{NODE_MAJOR}", f"--outfile={work / 'inspector.cjs'}"], env=env)
        (work / "src/server/pdf").mkdir(parents=True, exist_ok=True)
        for name in ("inspect-worker.mts", "inspection-limits.mjs"):
            shutil.copy(repo / "src/server/pdf" / name, work / "src/server/pdf" / name)
    # Started from its own folder: each file is checked by a fresh Node process that it starts from there.
    start("pdf-inspector", [str(bin_dir / "node"), "inspector.cjs"],
          {"PDF_INSPECTOR_TOKEN": token, "PDF_INSPECTOR_HOST": "127.0.0.1", "PDF_INSPECTOR_PORT": "8327"}, cwd=work)


def check_pdf_inspector(key):
    """A one-page PDF through the gateway: 204 with the page count when the checker works, 401 without its key."""
    pdf = (b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
           b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")
    results = []
    for headers in ({}, {"Authorization": f"Bearer {key}"}):
        req = urllib.request.Request("http://127.0.0.1:8080/inspect", data=pdf, method="POST",
                                     headers={"Content-Type": "application/pdf", **headers})
        for _ in range(30):
            try:
                with urllib.request.urlopen(req, timeout=15) as r:
                    results.append(f"{r.status} {r.headers.get('X-PDF-Result')}")
                break
            except urllib.error.HTTPError as e:
                if e.code == 502:  # the checker is still starting
                    time.sleep(2)
                    continue
                results.append(str(e.code))
                break
            except Exception:
                time.sleep(2)
        else:
            results.append("no answer")
    return f"without key {results[0]} (want 401), with key {results[1]} (want 204 with the page count)"


DATASET = os.environ.get("ADR_DATASET", "adr-reader-models")
KAGGLE_CLI = "kaggle==2.2.6"


def find_models(top):
    """The folder under top that holds Modelfile, the structurer .gguf and detector/model.pt."""
    top = pathlib.Path(top)
    if not top.is_dir():
        return None
    for modelfile in top.rglob("Modelfile"):
        d = modelfile.parent
        if list(d.glob("*.gguf")) and (d / "detector" / "model.pt").exists():
            return d
    return None


def model_dir():
    """The private dataset folder that holds Modelfile, the structurer .gguf and detector/model.pt + result.json: on
    Kaggle the dataset added as input; elsewhere ADR_MODEL_DIR, or the same dataset downloaded with a Kaggle API
    token."""
    if ON_KAGGLE:
        found = find_models("/kaggle/input")
        if found:
            return found
        sys.exit("Model files not found: add the private dataset (Modelfile, *.gguf, detector/model.pt, "
                 "detector/result.json).")
    for top in (os.environ.get("ADR_MODEL_DIR", ""), WORK / "models"):
        found = top and find_models(top)
        if found:
            return found
    token = secret("KAGGLE_API_TOKEN")
    run([sys.executable, "-m", "pip", "install", "-q", KAGGLE_CLI])
    env = {**os.environ, "KAGGLE_API_TOKEN": token}
    # The dataset's full name is <user>/adr-reader-models: ask Kaggle for it rather than for the user name.
    listing = subprocess.run([sys.executable, "-m", "kaggle", "datasets", "list", "--mine", "-s", DATASET, "--csv"],
                             capture_output=True, text=True, env=env)
    refs = [line.split(",")[0] for line in listing.stdout.splitlines()[1:] if line.split(",")[0].endswith("/" + DATASET)]
    if not refs:
        sys.exit(f"Kaggle shows no dataset of yours named {DATASET}: check the token, and that the upload finished "
                 "(kaggle.com > Your Work > Datasets).")
    say(f"download the model files from Kaggle ({refs[0]}, about 0.7 GB)")
    subprocess.run([sys.executable, "-m", "kaggle", "datasets", "download", refs[0], "-p", str(WORK / "models"),
                    "--unzip", "-q"], check=True, env=env)
    found = find_models(WORK / "models")
    if not found:
        sys.exit(f"The dataset {refs[0]} has no Modelfile, *.gguf and detector/model.pt.")
    return found


def download(url, dest):
    say(f"download {url}")
    urllib.request.urlretrieve(url, dest)
    return dest


def main():
    access_key = secret("MODEL_SERVER_TOKEN")
    inspector_key = secret("PDF_INSPECTOR_TOKEN", required=False) or access_key
    tunnel_token = secret("CF_TUNNEL_TOKEN", required=False) if ON_KAGGLE else os.environ.get("CF_TUNNEL_TOKEN", "")
    models = model_dir()
    count = gpus()
    if count:
        run("nvidia-smi --query-gpu=index,name,memory.total --format=csv")
    else:
        say("NO GPU: this machine has no NVIDIA GPU, so a photo would take longer than the app's 140 second limit. "
            "On Kaggle, set Accelerator to GPU T4 x2; on a rented machine, pick one with a GPU.")
        sys.exit(1)

    # 1. Ollama, pinned, listening on loopback only.
    if not shutil.which("zstd"):  # Ollama's installer stops without it
        run(root("apt-get update -qq") + " && " + root("apt-get install -y -qq zstd"))
    if not shutil.which("ollama"):
        run(f"curl -fsSL https://ollama.com/install.sh | OLLAMA_VERSION={OLLAMA_VERSION} sh")
    start("ollama", ["ollama", "serve"], {
        "OLLAMA_HOST": "127.0.0.1:11434", "OLLAMA_KEEP_ALIVE": "24h", "OLLAMA_MAX_LOADED_MODELS": "3",
        "OLLAMA_NUM_PARALLEL": "2",
    })
    wait_http("http://127.0.0.1:11434/api/version")

    # 2. The pack helper, on the second GPU (when there are two) so the first stays with the reader.
    run([sys.executable, "-m", "pip", "install", "-q", "rapidocr==3.10.1", "onnxruntime==1.32.0"])
    try:  # Kaggle has these; a rented machine may not
        import torch  # noqa: F401
        import torchvision  # noqa: F401
    except ImportError:
        run([sys.executable, "-m", "pip", "install", "-q", "torch", "torchvision"])
    repo = WORK / "repo"
    if not repo.exists():
        run(["git", "clone", "--depth", "1", "-b", REPO_BRANCH, REPO, str(repo)])
    start("helper", [sys.executable, str(repo / "ml/detector/serve.py"), "--model", str(models / "detector/model.pt"),
                     "--host", "127.0.0.1", "--port", "11500"], {"CUDA_VISIBLE_DEVICES": "1" if count > 1 else "0"})

    # 2b. The PDF checker, so PDF uploads are checked before the app takes them.
    pdf_inspector(repo, inspector_key)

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
    # The gateway file of the branch this script came from; the dataset's copy only when the repository has none.
    caddyfile = repo / "deploy/kaggle/Caddyfile.kaggle"
    if not caddyfile.exists():
        caddyfile = next(pathlib.Path("/kaggle/input").rglob("Caddyfile.kaggle"), None)
    if caddyfile is None:
        sys.exit("Caddyfile.kaggle not found: put it in the private dataset next to this script.")
    start("gateway", [str(caddy), "run", "--config", str(caddyfile), "--adapter", "caddyfile"],
          {"MODEL_SERVER_TOKEN": access_key})

    # 5. The tunnel: with a token, the fixed public hostname set in Cloudflare points at http://localhost:8080. Without
    #    one, Cloudflare gives a free temporary address.
    cloudflared = WORK / "cloudflared"
    if not cloudflared.exists():
        download("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64", cloudflared)
        cloudflared.chmod(0o755)
    if tunnel_token:
        start("tunnel", [str(cloudflared), "tunnel", "--no-autoupdate", "run"], {"TUNNEL_TOKEN": tunnel_token})
    else:
        start("tunnel", [str(cloudflared), "tunnel", "--no-autoupdate", "--url", "http://localhost:8080"])

    # 6. Checks through the gateway, and load every model once so the first real photo is not slow.
    auth = {"Authorization": f"Bearer {access_key}"}
    say(f"gateway without key: {wait_http('http://127.0.0.1:8080/api/tags')[0]} (want 401)")
    say(f"gateway admin path: {wait_http('http://127.0.0.1:8080/api/pull', auth)[0]} (want 404)")
    status, body = wait_http("http://127.0.0.1:8080/api/tags", auth)
    say(f"models: {status} {[m['name'] for m in json.loads(body or b'{}').get('models', [])]}")
    say(f"helper: {wait_http('http://127.0.0.1:8080/detector/health', auth)}")
    say(f"PDF checker: {check_pdf_inspector(inspector_key)}")
    for name in READER_MODELS[:1] + ["adr-structurer:v2", CHAT_MODEL]:
        req = urllib.request.Request("http://127.0.0.1:11434/api/chat", data=json.dumps({
            "model": name.strip(), "stream": False, "keep_alive": "24h",
            "messages": [{"role": "user", "content": "ok"}], "options": {"num_predict": 1}}).encode())
        t = time.time()
        urllib.request.urlopen(req, timeout=600).read()
        say(f"warmed {name} in {time.time() - t:.0f} s")
    tunnel_log = LOGS / "tunnel.log"
    address = None
    if not tunnel_token:
        address = temporary_address(tunnel_log, 0, access_key)
    elif FRONT_DOOR:
        say("ADR_FRONT_DOOR is ignored: with CF_TUNNEL_TOKEN the address is already fixed.")
    say("READY. Now open <API URL>/health/reader: it should say reader ok and helper ok.")

    # 7. Stay up, restart anything that stops, until the session limit is near.
    end = time.time() + KEEP_HOURS * 3600
    while time.time() < end:
        time.sleep(300)
        for name, (cmd, env, cwd, p) in list(procs.items()):
            if p.poll() is not None:
                say(f"{name} stopped (exit {p.returncode}); restarting")
                logged = tunnel_log.stat().st_size if tunnel_log.exists() else 0
                start(name, cmd, env, cwd)
                if name == "tunnel" and not tunnel_token:
                    address = temporary_address(tunnel_log, logged, access_key) or address
        keep_front_door(address, access_key)
        say("alive: " + ", ".join(f"{n}={'up' if p.poll() is None else 'down'}" for n, (*_, p) in procs.items()))


if __name__ == "__main__":
    main()
