import { expect, it } from "vite-plus/test";
import { compareRetention, carryForward } from "./scient-alignment-retention.mjs";

const path = "apps/server/src/orchestration-v2/EventSink.ts";
const before = "const save = Effect.fn(function* () { yield* write(x); });";
const after = 'const save = Effect.fn(function* () { yield* write(x, "command"); });';
const other = 'function other() { write(x,"command"); }';

it("locates dropped arguments in the right function, even with other identical calls", () => {
  const current = compareRetention(path, [before, before, after + other, before + other]);
  expect(current).toMatchObject([
    { kind: "new", scope: "module.save", shorterCall: "write", sample: '"command"' },
  ]);
  expect(compareRetention(path, [after, before, after, before])).toMatchObject([
    { kind: "inherited", shorterCall: "write" },
  ]);
  expect(compareRetention(path, [after, before, after, after])).toEqual([]);
});
it("reopens a reviewed difference when either side changes and requires a reason", () => {
  const versions = [after, before, after, before];
  const [{ id }] = compareRetention(path, versions);
  const decision = { [id]: { kind: "intentional", reason: "Separate command lane" } };
  expect(compareRetention(path, versions, decision)).toEqual([]);
  expect(compareRetention(path, versions, { [id]: { kind: "intentional" } })).toHaveLength(1);
  expect(
    compareRetention(path, [after, before, after, before.replace("x", "y")], decision),
  ).toHaveLength(1);
  expect(
    compareRetention(path, [after, before, after.replace("command", "urgent"), before], decision),
  ).toHaveLength(1);
});
it("flags a retained guard even if T3 only removed code and ignores branding and trivia", () => {
  const guarded = "function run(){ if (busy) return; act(); }";
  expect(
    compareRetention(path, [guarded, guarded, "function run(){act()}", guarded]),
  ).toMatchObject([{ kind: "shared edit" }]);
  expect(
    compareRetention(path, [
      "",
      "",
      "function run(){ log('T3 Code'); }",
      '// local\nfunction run() {log("Scient")}',
    ]),
  ).toEqual([]);
});

it("keeps renamed calls visible across alignments until resolution", () => {
  const local = before.replace("write", "writeOwned");
  const [loss] = compareRetention(path, [before, local, after, local]);
  const decisions = carryForward({ findings: [loss], decisions: {} });
  expect(compareRetention(path, [after, local, after, local], decisions)).toMatchObject([
    { kind: "inherited", status: "open" },
  ]);
  const tracked = {
    ...decisions,
    [loss.key]: { ...decisions[loss.key], kind: "tracked", reason: "issue #42" },
  };
  expect(compareRetention(path, [after, local, after, local + "\n"], tracked)).toMatchObject([
    { status: "tracked", reason: "issue #42" },
  ]);
  expect(
    carryForward({
      findings: compareRetention(path, [after, local, after, after], tracked),
      decisions: tracked,
    }),
  ).toEqual({});
});

it("checks runtime arguments in schema heritage and distinguishes formatting", () => {
  const v = 'class A extends Schema.Class<A>("A")({ id, priority }) {}';
  expect(compareRetention(path, ["", "", v, v.replace(", priority", "")])).toMatchObject([
    { kind: "new", sample: "priority" },
  ]);
  expect(
    compareRetention("apps/web/src/a.tsx", [
      "",
      "",
      "const x = <p>\n  Text </p>; fn(1,);",
      "const x=<p>Text</p>;fn(1);",
    ]),
  ).toEqual([]);
});

it("keeps an acknowledgement across unrelated shared edits outside its context", () => {
  const prefix = "function save(){a(); b(); c(); d();";
  const [a, b] = ["write(x,1)}", "write(x)}"].map((s) => prefix + s);
  const [{ id }] = compareRetention(path, ["", "", a, b]);
  expect(
    compareRetention(path, [a, b, a.replace("a()", "aa()"), b.replace("a()", "aa()")], {
      [id]: { kind: "equivalent", reason: "reviewed" },
    }),
  ).toEqual([]);
});

it.each(["open", "tracked"])("reopens a fresh loss within a previously %s scope", (kind) => {
  const up = "function make(){ quote(); write(x); }";
  const local = up.replace("quote", "quoteOwned");
  const [initial] = compareRetention(path, ["", "", up, local]);
  const decisions = carryForward({ findings: [initial], decisions: {} });
  Object.assign(decisions[initial.key], { kind, reason: "issue #42" });
  const next = up.replace("write(x)", 'write(x,"command")');
  const findings = compareRetention(path, [up, local, next, local], decisions);
  expect(findings).toMatchObject([
    { kind: "new", status: "changed", previousReason: "issue #42", shorterCall: "write" },
  ]);
  const exported = carryForward({ findings, decisions });
  expect(exported[initial.key]).toMatchObject({
    kind: "open",
    id: findings[0].id,
    previousReason: "issue #42",
  });
  expect(exported[initial.key]).not.toHaveProperty("reason");
});
it("retains an incomplete tracked decision as open", () => {
  const local = before.replace("write", "writeOwned");
  const [initial] = compareRetention(path, ["", "", after, local]);
  const decisions = carryForward({ findings: [initial], decisions: {} });
  decisions[initial.key].kind = "tracked";
  const findings = compareRetention(path, [after, local, after, local], decisions);
  expect(carryForward({ findings, decisions })[initial.key].kind).toBe("open");
});
