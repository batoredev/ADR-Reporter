"""Finds training photos that are near-copies of a test photo, so training can leave them out (train.py --exclude).

    .venv-ml/Scripts/python.exe -I ml/detector/leaks.py --test <test dir> --train <dir> [<dir> ...] --out <file>

The same strip is often photographed twice in a row under consecutive names (tab_999, tab_1000), one shot landing
in the train split and one in the test split, so names alone do not find them. Each photo is reduced to a
256-bit difference hash; a training photo whose hash, in any quarter turn or mirror image, is within --max
bits of a test photo's is listed. Measured on "major project": copies differ by 0-4 bits, different photos by 45+.

Where every photo shares one background the hash matches different packs too ("medicine strips": all shot on one
table, different strips 8-20 bits apart). Such sets name each copy after its source photo, so --by-name REGEX
instead lists training photos whose name, with REGEX removed, is also a test photo's (strips: "_\\d+deg_.*$").
"""

import argparse
import re
from pathlib import Path

import numpy as np
from PIL import Image

PHOTOS = (".jpg", ".jpeg", ".png")


def dhash(img):
    a = np.asarray(img.convert("L").resize((17, 16), Image.BILINEAR), dtype=np.int16)
    return (a[:, 1:] > a[:, :-1]).flatten()


def variants(img):
    out = []
    for angle in (0, 90, 180, 270):
        turned = img.rotate(angle, expand=True)
        out += [dhash(turned), dhash(turned.transpose(Image.FLIP_LEFT_RIGHT))]
    return out


def photos(folder):
    return sorted(p for p in Path(folder).iterdir() if p.suffix.lower() in PHOTOS)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--test", required=True)
    parser.add_argument("--train", nargs="+", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--max", type=int, default=20)
    parser.add_argument("--by-name", metavar="REGEX", help="match on source names instead of pixels")
    args = parser.parse_args()
    if args.by_name:
        source = lambda p: re.sub(args.by_name, "", p.name)
        test_sources = {source(p) for p in photos(args.test)}
        train = [p for folder in args.train for p in photos(folder)]
        leaked = [p.name for p in train if source(p) in test_sources]
        args.out.write_text("".join(f"{n}\n" for n in leaked), encoding="utf-8")
        print(f"{len(leaked)} of {len(train)} training photos share a source name with a test photo; listed in {args.out}")
        return
    test = np.array([dhash(Image.open(p)) for p in photos(args.test)])
    leaked, checked = [], 0
    for folder in args.train:
        for p in photos(folder):
            checked += 1
            with Image.open(p) as img:
                if min(int((test != v).sum(axis=1).min()) for v in variants(img)) <= args.max:
                    leaked.append(p.name)
    args.out.write_text("".join(f"{n}\n" for n in leaked), encoding="utf-8")
    print(f"{len(leaked)} of {checked} training photos copy one of {len(test)} test photos; listed in {args.out}")


if __name__ == "__main__":
    main()
