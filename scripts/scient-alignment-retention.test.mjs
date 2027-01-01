import { expect, it } from "vite-plus/test";
import { compareRetention } from "./scient-alignment-retention.mjs";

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
