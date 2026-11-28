"""Real Indian medicine products as pack entries for packs.py, so the structurer meets thousands of real brands,
compositions and companies instead of a few dozen.

Source: "Indian Pharmaceutical Products" by rishgeeky on Kaggle (MIT licence), downloaded with
    .venv-ml/Scripts/python.exe -I ml/kaggle_download.py rishgeeky/indian-pharmaceutical-products
into ml/data (gitignored). Without it, packs.py uses only its own entries.

Each entry has the shape of packs.TRAIN plus the company that sells it:
(brand, form, front generic text, composition lines, brand-line strengths, pack sizes, company).
Products whose brand matches a reporter's test pack or a packs.HELD brand are left out, and a fixed 5% of brands
(by a hash of the brand) are kept for the held-out hard set only.
"""

import ast
import csv
import hashlib
import re
from functools import lru_cache
from pathlib import Path

SOURCE = Path("ml/data/kaggle-indian-pharmaceutical-products/dataset/indian_pharmaceutical_products_clean.csv")
TEST_BRANDS = ("flutifer", "meftal", "moxikind")
# dataset form -> (packs.py form, which decides the composition header and warnings; word on the generic line)
FORMS = {
    "tablet": ("tablet", "Tablets IP"), "capsule": ("capsule", "Capsules IP"), "syrup": ("syrup", "Syrup"),
    "suspension": ("syrup", "Oral Suspension"), "injection": ("injection", "Injection IP"),
    "cream": ("cream", "Cream"), "gel": ("cream", "Gel"), "ointment": ("ointment", "Ointment IP"),
    "inhaler": ("inhaler", "Inhalation Aerosol"),
}
FORM_WORDS = re.compile(r"(?:\s+(?:tablets?|capsules?|syrup|suspension|oral|injection|cream|gel|ointment|inhaler|"
                        r"drops?|eye|ear|nasal|spray|respules|solution|powder|infusion|for|dry|kid|pediatric))+\s*$", re.I)
SIZE = re.compile(r"^(strip|bottle|vial|tube|box|packet|ampoule|pack)\s+of\s+([\d.]+)\s*(ml|gm|g|tablets?|capsules?|injection|units?)?", re.I)


def spaced(strength):
    """'500mg' -> '500 mg', '30mg/5ml' -> '30 mg' (the header already says 'Each 5 ml'), '1% w/w' kept."""
    s = re.sub(r"/\s*5\s*ml$", "", strength.strip(), flags=re.I)
    return re.sub(r"(\d)\s*(mg|mcg|g|iu|ml|%)", lambda m: f"{m[1]} {m[2]}" if m[2] != "%" else f"{m[1]}%", s, flags=re.I)


def held_out(brand):
    return int(hashlib.sha1(brand.lower().encode()).hexdigest(), 16) % 20 == 0


def entry(row, held_brands):
    form, word = FORMS.get(row["dosage_form"], (None, None))
    if not form or row["is_discontinued"] != "False":
        return None
    name = FORM_WORDS.sub("", row["brand_name"]).strip()
    tokens = name.split()
    cut = next((i for i, t in enumerate(tokens) if re.search(r"\d", t)), len(tokens))
    brand, suffix = " ".join(tokens[:cut]), " ".join(tokens[cut:])
    if not re.fullmatch(r"[A-Za-z][A-Za-z\-' ]{2,24}", brand) or any(b in brand.lower() for b in held_brands):
        return None
    try:
        parts = ast.literal_eval(row["active_ingredients"])
    except (ValueError, SyntaxError):
        return None
    if not 1 <= len(parts) <= 3 or any(not re.fullmatch(r"[A-Za-z][A-Za-z ,()\-]{2,48}", p.get("name") or "") for p in parts):
        return None
    names = [p["name"].strip() for p in parts]
    if any(not re.search(r"\d", p.get("strength") or "") for p in parts):
        return None
    generic = (names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]) + " " + word
    lines = [f"{n} IP {spaced(p['strength'])}" for n, p in zip(names, parts)]
    size = SIZE.match(row["packaging_raw"] or "")
    if size:
        count, unit = size[2].rstrip("0").rstrip(".") if "." in size[2] else size[2], (size[3] or "").lower()
        unit = {"gm": "g", "tablet": "Tablets", "tablets": "Tablets", "capsule": "Capsules", "capsules": "Capsules",
                "injection": "Vial", "unit": "Units", "units": "Units"}.get(unit, unit)
        sizes = [f"{count} {unit}".strip() if unit else count]
    else:
        sizes = {"tablet": ["10 Tablets"], "capsule": ["10 Capsules"], "injection": ["1 Vial"]}.get(form, ["1 Unit"])
    strengths = [f" {suffix}", ""] if suffix else [""]
    company = re.sub(r"\s+", " ", row["manufacturer"]).strip()
    if not company:
        return None
    return brand, form, generic, lines, strengths, sizes, company


@lru_cache(maxsize=1)
def load(held_brands=()):
    """(train entries, held entries), one per brand stem and form; empty when the source is not downloaded."""
    if not SOURCE.exists():
        return [], []
    skip = tuple(b.lower() for b in TEST_BRANDS + held_brands)
    seen, train, held = set(), [], []
    with SOURCE.open(encoding="utf-8") as f:
        for row in csv.DictReader(f):
            e = entry(row, skip)
            if not e or (e[0].lower(), e[1]) in seen:
                continue
            seen.add((e[0].lower(), e[1]))
            (held if held_out(e[0]) else train).append(e)
    return train, held


def companies():
    train, held = load()
    return sorted({e[6] for e in train})


if __name__ == "__main__":
    import random
    train, held = load()
    print(f"{len(train)} training entries, {len(held)} held out, {len(companies())} companies")
    for e in random.Random(3).sample(train, 6):
        print(e)
