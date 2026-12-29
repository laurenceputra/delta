#!/usr/bin/env python3
"""Read pinned LTA PCU tables for review."""
import argparse
import hashlib
import json
import re
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

DOCUMENTS = {
    "january": "72afee1da8279d46cb0648c51c27a29cdb0a48e45961a40166c4538fed2872d3",
    "september": "698957274233ce7ffb22dae2a66129fb0b8b3fca1866176eb0c31fd192e29098",
    "datamall": "a7b8bb19b5d272e0554a9eb88097742a66bd3390ba46421a1bff10ff65497312",
    "onemotoring": "6c19e77d6e0b4cc12beb235349576d51248e88d9aa1e36567c7cc3389f211d78",
}
# Reviewed gantry-number row, from the first expressway column to the last.
EXPRESSWAY_IDS = ("36", "52,53,74", "41", "54", "31,33,34", "68", "35", "46,67",
                  "51", "30", "73", "80", "50", "90,91", "92,93", "32,45", "37,38", "42", "65")
EXPRESSWAY = {key: 441.16 + i * 38.585 for i, key in enumerate(EXPRESSWAY_IDS)}


def minute(value):
    h, m = map(int, value.split(":"))
    if h >= 24 or m >= 60:
        raise ValueError(f"Invalid clock {value}")
    return h * 60 + m


def cells(path, source):
    if hashlib.sha256(path.read_bytes()).hexdigest() != DOCUMENTS[source]:
        raise ValueError(f"Unreviewed {source} PDF revision")
    xml = subprocess.check_output(["pdftotext", "-bbox-layout", path, "-"])
    pages = ET.fromstring(xml).findall(".//{*}page")
    if len(pages) != 5:
        raise ValueError("Expected five pages")
    header_y = 162.9 if source == "january" else 174.9
    result = {}
    last = None
    for page in pages[2:4]:
        words = [(w.text, (float(w.get("xMin")) + float(w.get("xMax"))) / 2,
                  float(w.get("yMin"))) for w in page.findall(".//{*}word")]
        for label, center in EXPRESSWAY.items():
            if sum(t == label and abs(x - center) < 4 and abs(y - header_y) < .2
                   for t, x, y in words) != 1:
                raise ValueError(f"Missing or shifted header {label}")
        rows = sorted((y, t) for t, x, y in words if 40 < x < 51 and re.fullmatch(r"\d\d:\d\d", t))
        for y, start in rows:
            end, = [t for t, x, yy in words if 60 < x < 70 and abs(y - yy) < .2
                    and re.fullmatch(r"\d\d:\d\d", t)]
            a, b = minute(start), minute(end)
            if b <= a or (last is not None and a != last):
                raise ValueError(f"Missing, duplicate or invalid row near {start}")
            last = b
            prices = [(t, x) for t, x, yy in words if x >= 422 and abs(y-yy) < .2 and t.startswith("$")]
            if any(sum(abs(x-center) < 8 for center in EXPRESSWAY.values()) != 1 for t,x in prices):
                raise ValueError(f"Unassigned expressway price at {start}")
            for label, center in EXPRESSWAY.items():
                matches = [t for t, x, yy in words if abs(x - center) < 8 and abs(y - yy) < .2]
                if len(matches) > 1 or matches and not re.fullmatch(r"\$\d+\.\d\d", matches[0]):
                    raise ValueError(f"Ambiguous cell {label} {start}")
                # A blank remains null. This audit never infers zero.
                result.setdefault(label, []).append([a, b, int(matches[0][1:].replace(".", "")) if matches else None])
    if any(len(rows) != 78 or rows[0][0] != 420 or rows[-1][1] != 1200 for rows in result.values()):
        raise ValueError("Unexpected table coverage")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    period = parser.add_mutually_exclusive_group()
    period.add_argument("--september", type=Path)
    period.add_argument("--january", type=Path)
    parser.add_argument("november", type=Path, nargs="*")
    args = parser.parse_args()
    source = "january" if args.january else "september"
    dated_pdf = args.january or args.september
    if dated_pdf and not args.november:
        print(json.dumps(cells(dated_pdf, source), indent=2))
        raise SystemExit(0)
    if dated_pdf or len(args.november) != 2:
        parser.error("Supply --january PDF, --september PDF, or the November DataMall and OneMotoring PDFs")
    datamall, onemotoring = args.november
    left, right = cells(datamall, "datamall"), cells(onemotoring, "onemotoring")
    if left != right:
        raise SystemExit("LTA PDFs disagree")
    print(json.dumps(left, indent=2))
