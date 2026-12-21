"""The pack helper: finds the batch/date block on a medicine pack photo and returns it cut out, enlarged and turned
both ways, so the reader can read it close up; reads the printed text with a separate text-recognition engine
(RapidOCR, PP-OCRv6 small, on the CPU) to check the reader against; and makes a smaller, upright copy of a large photo
for the reader to look at. Runs next to Ollama (the same machine and GPU).

    pip install rapidocr==3.10.1 onnxruntime==1.32.0   (its models are in the package; without it /read-text says 501)

    .venv-ml/Scripts/python.exe ml/detector/serve.py --model ml/runs/detector/<run>/model.pt [--port 11500]

    GET  /health      -> {"ok": true, "text": bool}
    POST /date-crops  (body: the photo, JPEG or PNG) -> {"found": bool, "score": float, "crops": [{"angle", "jpeg"}]}
    POST /read-text   (body: the photo) -> {"views": [[{"text", "score"}]]}: the whole photo, then the block each way up
    POST /reading-copy?pixels=N  (body: the photo) -> {"jpeg": base64}, upright and at most N pixels, or {"jpeg": null}
                      when the photo is already that small and upright

Listens on 127.0.0.1 only unless --host says otherwise; set PACK_DETECTOR_URL=http://127.0.0.1:11500 for the app.
A photo over 15 MB is refused, and Pillow's limit on image size guards against decompression bombs.
"""

import argparse
import base64
import io
import json
import threading
import warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import numpy as np
import torch
from PIL import Image, ImageOps, UnidentifiedImageError
from torchvision.models.detection import fasterrcnn_mobilenet_v3_large_fpn
from torchvision.models.detection.faster_rcnn import FastRCNNPredictor
from torchvision.transforms.functional import to_tensor

MAX_BYTES = 15 * 1024 * 1024
# A phone photo is about 12 million pixels. A small, highly compressible file can claim far more and fill memory
# when decoded, so the size is checked from the header before decoding, and Pillow's own warning is made an error.
MAX_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
warnings.simplefilter("error", Image.DecompressionBombWarning)
MIN_COPY = 500_000  # a reading copy is never made smaller than this: the print would be lost
UPRIGHT = (None, 1)  # EXIF orientations that need no turning
ORIENTATION = 0x0112
DECODES = threading.BoundedSemaphore(2)  # at most two photos decoded at once
DATE = 2  # class index: background, name, date


class TextEngine:
    """Reads printed text. One photo at a time, on a few CPU cores, so the GPU stays with the reader."""

    def __init__(self):
        from rapidocr import RapidOCR

        self.engine = RapidOCR(params={"EngineConfig.onnxruntime.intra_op_num_threads": 4, "Global.log_level": "error"})
        self.lock = threading.Lock()

    def lines(self, img):
        with self.lock:
            out = self.engine(np.array(img.convert("RGB"))[:, :, ::-1])
        return [{"text": t, "score": round(float(s), 3)} for t, s in zip(out.txts or [], out.scores or [])]


def best_device():
    """The graphics card only when it has room to spare. The detector takes 0.3 s on the CPU, and on a 4 GB card the
    memory it holds pushes part of the reading model off the card, which costs far more than that on every photo."""
    if torch.cuda.is_available() and torch.cuda.get_device_properties(0).total_memory >= 10 * 1024**3:
        return "cuda"
    return "cpu"


class Finder:
    def __init__(self, model_path, threshold, device=None):
        result = json.loads((Path(model_path).parent / "result.json").read_text(encoding="utf-8"))
        self.side = result["max_side"]
        self.threshold = threshold
        self.device = device or best_device()
        model = fasterrcnn_mobilenet_v3_large_fpn(weights=None, weights_backbone=None, min_size=round(self.side * 0.64),
                                                  max_size=self.side)
        model.roi_heads.box_predictor = FastRCNNPredictor(model.roi_heads.box_predictor.cls_score.in_features, 3)
        model.load_state_dict(torch.load(model_path, map_location="cpu", weights_only=True))
        self.model = model.eval().to(self.device)
        self.lock = threading.Lock()  # one GPU, one photo at a time

    @torch.no_grad()
    def date_crops(self, photo):
        with DECODES:
            return self._date_crops(photo)

    def _date_crops(self, photo):
        img = Image.open(io.BytesIO(photo))  # reads only the header
        if img.width * img.height > MAX_PIXELS:
            raise ValueError("photo too large")
        img.load()
        img = img.convert("RGB")
        scale = min(1.0, self.side / max(img.size))
        small = img.resize((round(img.width * scale), round(img.height * scale)))
        with self.lock:
            out = self.model([to_tensor(small).to(self.device)])[0]
        found = [(s.item(), b.tolist()) for b, l, s in zip(out["boxes"], out["labels"], out["scores"])
                 if l.item() == DATE and s.item() >= self.threshold]
        if not found:
            return {"found": False, "score": 0.0, "crops": []}
        score, (x1, y1, x2, y2) = max(found)
        x1, y1, x2, y2 = x1 / scale, y1 / scale, x2 / scale, y2 / scale
        mx, my = (x2 - x1) * 0.1, (y2 - y1) * 0.1
        crop = img.crop((max(0, x1 - mx), max(0, y1 - my), min(img.width, x2 + mx), min(img.height, y2 + my)))
        grow = 1400 / max(crop.size)
        if grow > 1:
            crop = crop.resize((round(crop.width * grow), round(crop.height * grow)), Image.LANCZOS)
        angles = (90, 270) if crop.height > crop.width * 1.3 else (0, 180)
        crops = []
        for angle in angles:
            buffer = io.BytesIO()
            crop.rotate(angle, expand=True).save(buffer, "JPEG", quality=92)
            crops.append({"angle": angle, "jpeg": base64.b64encode(buffer.getvalue()).decode()})
        return {"found": True, "score": round(score, 3), "crops": crops}


def open_photo(photo):
    img = Image.open(io.BytesIO(photo))  # reads only the header
    if img.width * img.height > MAX_PIXELS:
        raise ValueError("photo too large")
    return ImageOps.exif_transpose(img).convert("RGB")


def reading_copy(photo, pixels):
    """The photo upright and no larger than the reader needs: its time on a small graphics card grows with the size."""
    with DECODES:
        header = Image.open(io.BytesIO(photo))
        size = header.width * header.height
        if size <= pixels and header.getexif().get(ORIENTATION) in UPRIGHT:
            return {"jpeg": None}
        img = open_photo(photo)
        if size > pixels:
            scale = (pixels / size) ** 0.5
            img = img.resize((max(1, int(img.width * scale)), max(1, int(img.height * scale))), Image.LANCZOS)
        buffer = io.BytesIO()
        img.save(buffer, "JPEG", quality=90)
    return {"jpeg": base64.b64encode(buffer.getvalue()).decode()}


def read_text(finder, engine, photo):
    with DECODES:
        views = [engine.lines(open_photo(photo))]
    for crop in finder.date_crops(photo)["crops"]:
        views.append(engine.lines(Image.open(io.BytesIO(base64.b64decode(crop["jpeg"])))))
    return {"views": views}


def handler_for(finder, engine):
    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, body):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/health":
                self.reply(200, {"ok": True, "text": engine is not None})
            else:
                self.reply(404, {"error": "Not found."})

        def do_POST(self):
            url = urlsplit(self.path)
            if url.path not in ("/date-crops", "/read-text", "/reading-copy"):
                return self.reply(404, {"error": "Not found."})
            pixels = parse_qs(url.query).get("pixels", [""])[0]
            if url.path == "/reading-copy" and not (
                pixels.isascii() and pixels.isdigit() and len(pixels) < 10 and MIN_COPY <= int(pixels) <= MAX_PIXELS
            ):
                return self.reply(400, {"error": f"pixels must be between {MIN_COPY} and {MAX_PIXELS}."})
            if url.path == "/read-text" and engine is None:
                return self.reply(501, {"error": "The text engine is not installed."})
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BYTES:
                return self.reply(413 if length > MAX_BYTES else 400, {"error": "Send one photo of at most 15 MB."})
            try:
                photo = self.rfile.read(length)
                if url.path == "/date-crops":
                    body = finder.date_crops(photo)
                elif url.path == "/read-text":
                    body = read_text(finder, engine, photo)
                else:
                    body = reading_copy(photo, int(pixels))
                self.reply(200, body)
            except (UnidentifiedImageError, Image.DecompressionBombError, Image.DecompressionBombWarning, OSError, ValueError):
                self.reply(400, {"error": "The photo could not be opened."})

        def log_message(self, *args):  # no request logging: photos may show patient details
            pass

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=11500)
    parser.add_argument("--threshold", type=float, default=0.5)
    parser.add_argument("--device", choices=["cpu", "cuda"], help="default: the graphics card if it has 10 GB or more")
    args = parser.parse_args()
    if torch.get_num_threads() > 4:
        torch.set_num_threads(4)
    finder = Finder(args.model, args.threshold, args.device)
    try:
        engine = TextEngine()
    except ImportError:
        engine = None  # the reader then checks itself, as before
    server = ThreadingHTTPServer((args.host, args.port), handler_for(finder, engine))
    text = "with" if engine else "without (pip install rapidocr onnxruntime)"
    print(f"Pack helper on http://{args.host}:{args.port} ({finder.device}), {text} the text check", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
