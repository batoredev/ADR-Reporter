"""Downloads an openly licensed Kaggle dataset into its own new folder under ml/data (gitignored), with its credit.

    .venv-ml/Scripts/python.exe -I ml/kaggle_download.py <owner>/<dataset> [--out ml/data/kaggle-<dataset>]

Needs KAGGLE_USERNAME and KAGGLE_KEY in .env (the key is never printed). The licence is read from Kaggle, not
assumed: anything non-commercial, no-derivatives, unknown or "other" is refused. The archive is untrusted: it is
unpacked into the new folder only, and any entry that would land outside it is refused.
"""

import argparse
import os
import re
import sys
import zipfile
from pathlib import Path

OPEN = re.compile(r"^(cc0|public domain|mit|apache 2\.0|attribution 4\.0|cc by 4\.0|cc by-sa 4\.0|cc-by-sa-4\.0|"
                  r"attribution-sharealike 4\.0|database: open database|odc attribution|community data license)", re.I)


def load_keys():
    if Path(".env").exists():
        for line in Path(".env").read_text(encoding="utf-8").splitlines():
            m = re.match(r"\s*(?:export\s+)?(KAGGLE_(?:USERNAME|KEY))\s*=\s*(.*)", line)
            if m and not os.environ.get(m[1]):
                os.environ[m[1]] = m[2].strip().strip('"').strip("'")
    if not os.environ.get("KAGGLE_KEY"):
        sys.exit("KAGGLE_KEY is not set. Add it to .env (never paste it into a chat).")
    os.environ.setdefault("KAGGLE_API_TOKEN", os.environ["KAGGLE_KEY"])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("ref", help="owner/dataset")
    parser.add_argument("--out")
    args = parser.parse_args()
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", args.ref):
        sys.exit("Give the dataset as owner/dataset.")
    out = Path(args.out or f"ml/data/kaggle-{args.ref.split('/')[1]}")
    if out.exists() and any(out.iterdir()):
        sys.exit(f"{out} already has files; remove it first to download again.")
    load_keys()
    from kaggle.api.kaggle_api_extended import KaggleApi
    api = KaggleApi()
    api.authenticate()
    found = [d for d in api.dataset_list(search=args.ref.split("/")[1]) if d.ref == args.ref]
    if not found:
        sys.exit(f"{args.ref} was not found on Kaggle.")
    meta = found[0]
    licence = (getattr(meta, "license_name", None) or "").strip()
    if not OPEN.match(licence) or re.search(r"noncommercial|non-commercial|noderiv|\bnc\b|\bnd\b", licence, re.I):
        sys.exit(f"Not downloaded: the licence is '{licence or 'not stated'}', not an open licence.")
    out.mkdir(parents=True, exist_ok=True)
    api.dataset_download_files(args.ref, path=str(out), unzip=False, quiet=True)
    root = (out / "dataset").resolve()
    root.mkdir()
    for archive in out.glob("*.zip"):
        with zipfile.ZipFile(archive) as z:
            for member in z.infolist():
                if not str((root / member.filename).resolve()).startswith(str(root)):
                    sys.exit(f"Refused an archive entry outside the folder: {member.filename}")
            z.extractall(root)
        archive.unlink()
    (out / "ATTRIBUTION.txt").write_text(
        f"Dataset: \"{meta.title}\" by {args.ref.split('/')[0]} on Kaggle\n"
        f"https://www.kaggle.com/datasets/{args.ref}\nLicence: {licence}\n", encoding="utf-8")
    files = [p for p in root.rglob("*") if p.is_file()]
    print(f"{len(files)} files, {sum(p.stat().st_size for p in files) / 1e6:.1f} MB, licence {licence}; saved to {out}")


if __name__ == "__main__":
    main()
