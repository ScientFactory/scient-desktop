// Raw profiles stay on the runner. Retain only weighted source names and browser counters.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { relative, resolve, join } from "node:path";
const [tree, log, out] = process.argv.slice(2);
const dist = resolve(tree, "apps/web/dist/assets");
const maps = new Map();
function source({ url, lineNumber, columnNumber, functionName }) {
  const file = url?.match(/\/assets\/([\w.-]+\.js)(?:$|\?)/)?.[1];
  if (!file)
    return ["(idle)", "(program)", "(garbage collector)", "(root)"].includes(functionName)
      ? functionName
      : "[browser or runtime]";
  if (!maps.has(file)) {
    const path = join(dist, file + ".map");
    const raw = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
    if (raw) raw.sourcesContent = [];
    maps.set(file, raw ? new SourceMap(raw) : null);
  }
  if (lineNumber < 0 || columnNumber < 0) return "[unmapped] " + file;
  const entry = maps.get(file)?.findEntry(lineNumber, columnNumber);
  if (!entry?.originalSource) return "[unmapped] " + file;
  const name = relative(tree, resolve(dist, entry.originalSource));
  if (name.includes("node_modules/")) return "nm:" + name.split("node_modules/").pop();
  return name.startsWith("..") ? "[other]" : name;
}
function bucket() {
  return { samples: 0, self: new Map(), inclusive: new Map() };
}
function top(m) {
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, 45);
}
function summarize({ label, profile, before, after, timing }) {
  const frames = new Map(),
    parent = new Map();
  for (const { id, callFrame, children } of profile.nodes) {
    frames.set(id, source(callFrame));
    for (const child of children ?? []) parent.set(child, id);
  }
  const buckets = {};
  let t = profile.startTime;
  const origin = after.NavigationStart * 1e6;
  if (timing && !(origin >= t - 2000 && origin + timing.readyMs * 1000 <= profile.endTime))
    throw Error("Check navigation timebase in " + label + " " + [origin, t, profile.endTime]);
  for (let i = 0; i < profile.samples.length; i++) {
    t += profile.timeDeltas[i];
    const ms = (t - origin) / 1000;
    if (timing && (ms < 0 || ms > timing.readyMs)) continue;
    const chat = timing?.threadResources?.chat;
    const phase = chat
      ? ms < chat.startMs
        ? "beforeRequest"
        : ms < chat.endMs
          ? "request"
          : "afterResponse"
      : "full";
    const b = (buckets[phase] ??= bucket());
    b.samples++;
    let id = profile.samples[i];
    const self = frames.get(id);
    b.self.set(self, (b.self.get(self) ?? 0) + 1);
    const seen = new Set();
    while (id != null) {
      const name = frames.get(id);
      if (!seen.has(name)) b.inclusive.set(name, (b.inclusive.get(name) ?? 0) + 1);
      seen.add(name);
      id = parent.get(id);
    }
  }
  for (const b of Object.values(buckets)) {
    b.self = top(b.self);
    b.inclusive = top(b.inclusive);
  }
  const delta = {};
  if (!timing)
    for (const k of [
      "TaskDuration",
      "ScriptDuration",
      "LayoutDuration",
      "RecalcStyleDuration",
      "LayoutCount",
      "RecalcStyleCount",
    ])
      delta[k] = after[k] - before[k];
  if (!Object.keys(buckets).length) throw Error("Empty " + label);
  return { label, timing, delta, buckets };
}
const results = readFileSync(log, "utf8")
  .trim()
  .split("\n")
  .map((line) => summarize(JSON.parse(line)));
writeFileSync(out, JSON.stringify(results, null, 2));
console.log(results.map((x) => x.label));
if (results.length !== 14) throw Error("Incomplete profile set");
