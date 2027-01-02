#!/usr/bin/env python3
"""Markdown tables for a workloads.mjs or electron-launch.mjs result. Each cell is the median of
the run medians, with every run's median after it, so a difference smaller than the spread shows."""
import json, statistics, sys

data = json.load(open(sys.argv[1]))

def med(values):
    values = [v for v in values if isinstance(v, (int, float)) and not isinstance(v, bool)]
    return statistics.median(values) if values else None
def num(value):
    return "–" if value is None else f"{value:,.0f}" if abs(value) >= 100 else f"{value:g}" if value == int(value) else f"{value:.1f}"

if "launches" in data:
    good = [l for l in data["launches"] if "failed" not in l]
    print("| Electron launch, median ms (each launch) | " + " | ".join(sorted({l["label"] for l in good})) + " |")
    labels = sorted({l["label"] for l in good}); print("| --- |" + " ---: |" * len(labels))
    for kind in ("first", "repeat"):
        for key in ("devtoolsMs", "windowMs", "firstPaintMs", "sidebarMs", "composerMs", "usableMs"):
            row = [[l.get(key) for l in good if l["label"] == label and l["kind"] == kind] for label in labels]
            print(f"| {kind} · {key} | " + " | ".join(f"{num(med(v))} ({', '.join(num(x) for x in v)})" for v in row) + " |")
    memory = lambda l: l["memory"].get("pssMB", l["memory"].get("footprintMB"))
    print("| whole app memory, MB | " + " | ".join(num(med([memory(l) for l in good if l["label"] == label])) for label in labels) + " |")
    for l in good:
        if l.get("soakFailed"): print(f"Memory test failed after launch: {l['soakFailed']}")
        if l.get("soak"):
            first, last = l["soak"][0], l["soak"][-1]
            print(f"| soak {l['label']} round {l['round']} | {first} → {last} |")
    for l in data["launches"]:
        if "failed" in l: print(f"\nFAILED {l['label']} {l['kind']}: {l['failed'][:300]}")
    sys.exit()

runs = data["runs"]
labels = list(dict.fromkeys(r["label"] for r in runs))
rows = []
def row(name, get):
    cells = []
    for label in labels:
        values = []
        for run in runs:
            if run["label"] != label: continue
            try: value = get(run["cases"])
            except (KeyError, IndexError, TypeError, AttributeError): value = None
            values.append(med(value) if isinstance(value, list) else value)
        cells.append((med(values), values))
    if any(c[0] is not None for c in cells): rows.append((name, cells))

def steps(name, pick, keep=lambda s: True):
    for metric in ("paintMs", "longestFrameMs", "missedPct"):
        row(f"{name} · {metric}", lambda c, m=metric: [s[m] if s[m] is not None else 16 for s in pick(c) if keep(s)])

for key in ("visibleMs", "firstReplyMs", "paintMs"): row(f"send · {key}", lambda c, k=key: [s[k] for s in c["send"]["samples"]])
for side in ("sidebar", "right"):
    steps(f"panels · {side}, first use", lambda c: c["panels"][side], lambda s: s["first"])
    steps(f"panels · {side}, later", lambda c: c["panels"][side], lambda s: not s["first"])
for case in ("document", "source", "rendered"):
    row(f"{case} · open ms", lambda c: c[case]["openMs"])
    for part in ("maximize", "toggle", "threads"):
        for to in ("document", "conversation"):
            steps(f"{case} · {part} to {to}", lambda c: c[case][part], lambda s: not s["first"] and s["to"] == to)
for state in ("finished", "streaming"):
    for gesture in ("follow", "within", "away"):
        for metric in ("missedPct", "longestFrameMs", "mutations", "driftPx", "rendererTaskPct"):
            row(f"stream-scroll · {state}, {gesture} · {metric}", lambda c: [s.get(metric) for s in c["stream-scroll"][state][gesture]])
levels = sorted({a["level"] for r in runs for a in r["cases"].get("agents", [])})
for level in levels:
    at = lambda c: next(a for a in c["agents"] if a["level"] == level)
    name = f"{level} agents"
    row(f"{name} · typing p95 ms", lambda c: at(c)["typing"]["paintP95"])
    row(f"{name} · typing worst ms", lambda c: at(c)["typing"]["paintMax"])
    row(f"{name} · typing on a working one, p95 ms", lambda c: at(c)["working"]["typing"]["paintP95"])
    row(f"{name} · renderer on a working one, % core", lambda c: at(c)["working"]["renderer"]["taskPct"])
    row(f"{name} · renderer on an idle one, % core", lambda c: at(c)["renderer"]["taskPct"])
    row(f"{name} · switch paint ms", lambda c: [s["paintMs"] for s in at(c)["switches"]])
    row(f"{name} · switch content ms", lambda c: [s["contentMs"] for s in at(c)["switches"]])
    row(f"{name} · send visible ms", lambda c: [s["visibleMs"] for s in at(c)["sends"]])
    row(f"{name} · first reply ms", lambda c: [s["firstReplyMs"] for s in at(c)["sends"]])
    row(f"{name} · HTTP p99 ms", lambda c: at(c)["http"]["p99"])
    row(f"{name} · server CPU, % core", lambda c: at(c)["serverCpuPct"])
    row(f"{name} · commits/min", lambda c: at(c)["io"]["commitsPerMin"])
    row(f"{name} · server disk writes, KB/s", lambda c: at(c)["io"]["server"]["diskWriteBytesPerS"] / 1e3)
row("large project · switch paint ms", lambda c: c["large-project"]["switched"]["paintMs"])
row("large project · switch content ms", lambda c: c["large-project"]["switched"]["contentMs"])
row("large project · file tree ms", lambda c: c["large-project"]["treeMs"])
row("large project · find a file ms", lambda c: c["large-project"]["pickerMs"])
for case, name in (("large-project", "large project"), ("conversations", "conversations")):
    for key in ("sidebarMs", "rowsMs", "composerMs", "typedMs"):
        row(f"{name} · page load {key}", lambda c: [l[key] for l in c[case]["load"]])
for key in ("rowsInDom", "searchMs"): row(f"conversations · {key}", lambda c: c["conversations"][key])
row("conversations · renderer heap MB", lambda c: c["conversations"]["memory"]["heapMB"])
for key in ("missedPct", "longestFrameMs"): row(f"conversations · sidebar scroll {key}", lambda c: c["conversations"]["scroll"][key])
row("conversations · switch paint ms", lambda c: [s["paintMs"] for s in c["conversations"]["switches"]])
row("conversations · typing p95 ms", lambda c: c["conversations"]["typing"]["paintP95"])
row("conversations · send visible ms", lambda c: [s["visibleMs"] for s in c["conversations"]["send"]])
for window in ("withClient", "serverOnly"):
    at = lambda c: c["idle"][window]
    row(f"idle {window} · commits/min", lambda c: at(c)["commitsPerMin"])
    row(f"idle {window} · write-ahead log touches", lambda c: at(c)["walTouches"])
    for side in ("server", "children", "browser"):
        for key in ("cpuPct", "idleWakeupsPerS", "interruptWakeupsPerS", "contextSwitchesPerS", "diskWriteBytesPerS", "milliWatts", "footprintMB", "residentMB"):
            row(f"idle {window} · {side} {key}", lambda c: at(c)[side].get(key))
rows = [r for r in rows if r[0]]
print(f"{len(runs)} runs; each cell is the median, then every run\n")
print("| Measure | " + " | ".join(labels) + " |\n| --- |" + " ---: |" * len(labels))
for name, cells in rows:
    print(f"| {name} | " + " | ".join(f"{num(m)} ({', '.join(num(v) for v in values)})" for m, values in cells) + " |")
for run in runs:
    soak = run["cases"].get("soak")
    if soak:
        samples = soak["samples"]; late = samples[len(samples) // 2:]
        print(f"\nSoak {run['label']}, {soak['minutes']} min, {samples[-1]['sends']} messages and {samples[-1]['switches']} switches")
        for key in ("heapMB", "nodes", "listeners", "serverMB"):
            xs, ys = [s["minute"] for s in late], [s[key] for s in late]
            slope = statistics.linear_regression(xs, ys).slope * 60 if len(set(xs)) > 1 else float("nan")
            print(f"- {key}: {samples[0][key]} → {samples[-1][key]}; later half {slope:+.1f} per hour")
    for name, why in run["failed"].items(): print(f"\nFAILED {run['label']} round {run['round']} {name}: {why}")
