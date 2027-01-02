"""Locate prose missing, repeated or moved between Poppler and Ink captures."""

import argparse
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
import json
import re
from math import isfinite
from pathlib import Path
import sys
import unicodedata
import xml.etree.ElementTree as ET


WIDTH = 20


def letters(text):
    # Keep scripts and expand typographic ligatures. DOM spans sometimes
    # concatenate adjacent words, so whitespace cannot be an anchor boundary.
    return "".join(c for c in unicodedata.normalize("NFKD", text).casefold() if c.isalpha())


def windows(text):
    for start in range(len(text) - WIDTH + 1):
        yield start, text[start:start + WIDTH]


def reference(path):
    # Some embedded TeX fonts map glyphs to C0 controls. Poppler emits
    # these as raw bytes even in XHTML. Keep the word boxes and replace
    # only characters forbidden by XML 1.0, leaving markup errors visible.
    source = Path(path).read_text(encoding="utf-8-sig")
    source = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", "\ufffd", source)
    pages = ET.fromstring(source).findall(".//{*}page")
    candidates = {}
    counts = Counter()
    for number, page in enumerate(pages, 1):
        parts = []
        line = ""
        previous = None
        for word in page.iterfind(".//{*}word"):
            x, y, right, bottom = (float(word.attrib[k]) for k in ("xMin", "yMin", "xMax", "yMax"))
            token = letters(word.text or "")
            parts.append(token)
            # Avoid stitching columns, adjacent lines or isolated math symbols.
            height = bottom - y
            if previous is not None:
                end, top = previous
                if abs(y - top) > height / 3 or abs(x - end) > 2 * height:
                    line = ""
            previous = (right, y)
            if not line:
                first_y = y
            line = line + token if token else ""
            if len(line) >= WIDTH:
                candidates[line[:WIDTH]] = (number, round(first_y, 2))
                line = ""
        # A second occurrence may straddle lines or start mid-word.
        counts.update(key for _, key in windows("".join(parts)))
    anchors = {key: loc for key, loc in candidates.items() if counts[key] == 1}
    if not anchors:
        raise ValueError("No unique prose found in the Poppler word boxes")
    return len(pages), anchors


def fragments(row, require_lines):
    # Interpret offsets before filtering or expanding characters. A surrogate
    # pair consumes two DOM units, and a single ligature may become two letters.
    text = row["text"]
    if "lines" not in row:
        if require_lines and letters(text):
            raise ValueError(f"Missing line geometry for block {row['i']}")
        yield letters(text), row["y"], row["y"] + row["h"], False
        return
    raw = text.encode("utf-16-le")
    cursor = 0
    for start, end, top, bottom in row["lines"]:
        if start != cursor or not (start < end <= len(raw) // 2):
            raise ValueError(f"Invalid UTF-16 offsets for block {row['i']}")
        part = raw[2 * start:2 * end].decode("utf-16-le")
        if top is None and bottom is None:
            top = bottom = 0
        yield letters(part), top, bottom, True
        cursor = end
    if cursor * 2 != len(raw):
        raise ValueError(f"Incomplete line capture for block {row['i']}")


def capture(path, anchors, require_lines):
    layout = json.loads(path.read_text(encoding="utf-8-sig"))
    pages = layout["pages"]
    sheets = []
    for number in range(1, pages + 1):
        y, height = layout["sheets"][str(number)]
        if not isfinite(y) or not isfinite(height) or height <= 0 or (sheets and y < sheets[-1][1]):
            raise ValueError(f"Invalid bounds for sheet {number}")
        sheets.append((y, y + height))
    if not sheets or len(sheets) != len(layout["sheets"]):
        raise ValueError("Sheet count differs from Visual page count")

    sheet_tops = [a for a, _ in sheets]
    sheet_ends = [b for _, b in sheets]
    ends, rows, parts = [], [], []
    seen = set()
    for row in sorted(layout["rows"], key=lambda r: r["i"]):
        index = row["i"]
        if index in seen or not (0 <= index < layout["blocks"]):
            raise ValueError(f"Duplicate or unexpected block {index}")
        seen.add(index)
        for text, top, bottom, measured in fragments(row, require_lines):
            if not text:
                continue
            if not isfinite(top) or not isfinite(bottom) or bottom < top:
                raise ValueError(f"Invalid bounds for block {index}")
            first = bisect_right(sheet_ends, top)
            last = bisect_left(sheet_tops, bottom)
            touched = range(first + 1, last + 1) if bottom > top else ()
            parts.append(text)
            ends.append((ends[-1] if ends else 0) + len(text))
            rows.append((index, touched, top if measured else None))
    if layout["blocks"] - len(seen) != layout.get("pageBreaks", 0):
        raise ValueError("Incomplete Visual capture. Check unpainted blocks and page breaks.")

    hits = defaultdict(list)
    for offset, key in windows("".join(parts)):
        if key not in anchors:
            continue
        span = rows[bisect_left(ends, offset + 1):bisect_left(ends, offset + WIDTH) + 1]
        hit = {
            "blocks": sorted({index for index, _, _ in span}),
            "pages": sorted({page for _, touched, _ in span for page in touched}),
            "offSheet": any(not touched for _, touched, _ in span),
        }
        pdf_page, pdf_y = anchors[key]
        top = span[0][2]
        if top is not None and not hit["offSheet"] and hit["pages"] == [pdf_page]:
            # PDF coordinates are points. Capture at unscaled 96 CSS px/in.
            hit["dyPt"] = round((top - sheet_tops[pdf_page - 1]) * 72 / 96 - pdf_y, 2)
        hits[key].append(hit)
    return pages, hits


def classify(page, hits, limit):
    if not hits:
        return "missing"
    if len(hits) > 1:
        return "duplicated"
    if hits[0]["offSheet"]:
        return "offSheet"
    pages = hits[0]["pages"]
    if page not in pages:
        return "displaced"
    if len(pages) > 1:
        return "ambiguous"
    if limit is not None and abs(hits[0]["dyPt"]) > limit:
        return "vertical"
    return "matched"


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("bbox", type=Path, help="pdftotext -bbox XHTML")
    cli.add_argument("layout", type=Path, help="Ink *-layout.json")
    cli.add_argument("--baseline", type=Path, help="Earlier layout of this exact edition")
    cli.add_argument("--show-text", action="store_true", help="Include normalized excerpts")
    cli.add_argument("--max-dy-pt", type=float, help="Flag vertical drift above this many points")
    args = cli.parse_args()
    limit = args.max_dy_pt
    if limit is not None and (not isfinite(limit) or limit < 0):
        cli.error("--max-dy-pt must be a finite nonnegative number")
    try:
        count, anchors = reference(args.bbox)
        pages, hits = capture(args.layout, anchors, limit is not None)
        if args.baseline:
            prior_pages, prior = capture(args.baseline, anchors, limit is not None)
    except (ET.ParseError, ValueError, TypeError, KeyError, OSError) as error:
        cli.error(str(error))

    details = []
    summaries = [Counter() for _ in range(count)]
    offsets = defaultdict(list)
    regressions = 0
    for key, (page, y) in anchors.items():
        status = classify(page, hits[key], limit)
        summaries[page - 1][status] += 1
        if status in ("matched", "vertical") and "dyPt" in hits[key][0]:
            offsets[page].append(hits[key][0]["dyPt"])
        if status == "matched":
            continue
        item = {"pdfPage": page, "pdfY": y, "status": status, "visual": hits[key]}
        if args.show_text:
            item["excerpt"] = key
        unchanged = False
        if args.baseline:
            before = classify(page, prior[key], limit)
            item["previous"] = before
            unchanged = before == status and sorted(h["pages"] for h in prior[key]) == sorted(
                h["pages"] for h in hits[key]
            )
            if unchanged and status == "vertical":
                item["previousDyPt"] = prior[key][0]["dyPt"]
                unchanged = abs(hits[key][0]["dyPt"]) <= abs(item["previousDyPt"])
        item["review"] = not unchanged
        regressions += int(not unchanged)
        details.append(item)
    page_issue = count != pages and (not args.baseline or pages != prior_pages)
    report = {
        "pdfPages": count, "visualPages": pages, "pageCountNeedsReview": page_issue,
        "anchors": len(anchors), "anchorsNeedingReview": regressions,
        "unmeasuredPages": [p for p, summary in enumerate(summaries, 1) if not summary],
        "byPdfPage": {p: summary for p, summary in enumerate(summaries, 1)},
        "verticalPtByPdfPage": {
            p: {"count": len(values), "mean": round(sum(values) / len(values), 2),
                "meanAbsolute": round(sum(map(abs, values)) / len(values), 2),
                "maxAbsolute": max(map(abs, values))}
            for p, values in offsets.items()
        },
        "findings": details,
    }
    json.dump(report, sys.stdout, indent=2)
    print()
    return int(page_issue or regressions > 0)


if __name__ == "__main__":
    sys.exit(main())
