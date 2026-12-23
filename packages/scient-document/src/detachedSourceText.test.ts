import * as NodeV8 from "node:v8";
import * as NodeVM from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import { detachedSourceText } from "./detachedSourceText.ts";
import { DocumentPersistenceCoordinator } from "./persistenceCoordinator.ts";

NodeV8.setFlagsFromString("--expose-gc");
const collect = NodeVM.runInNewContext("gc") as () => void;
const MiB = 1024 * 1024;

function retainedMiB(run: () => unknown): number {
  collect();
  const before = process.memoryUsage().heapUsed;
  const kept = run();
  collect();
  collect();
  const after = process.memoryUsage().heapUsed;
  expect(kept).toBeTruthy();
  return (after - before) / MiB;
}

function megabyteDocument(): string {
  const line = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod.\n";
  return line.repeat(Math.ceil(MiB / line.length)).slice(0, MiB);
}

describe("detachedSourceText", () => {
  it("keeps every code unit, lone surrogates and CR included", () => {
    for (const text of ["", "a", "\r", "\ud83d", "x\udc00y\r\n😀", "שלום\r".repeat(20)]) {
      expect(detachedSourceText(text)).toBe(text);
    }
  });

  it("does not keep the string a short piece was sliced from", () => {
    const pieces: string[] = [];
    const retained = retainedMiB(() => {
      for (let index = 0; index < 64; index += 1) {
        const whole = `${index}`.padStart(4, "0") + megabyteDocument();
        pieces.push(detachedSourceText(whole.slice(2, 40)));
      }
      return pieces;
    });
    expect(retained).toBeLessThan(8);
  });
});

describe("document history memory", () => {
  it("keeps patches and indexed text, not a whole old version per edit", () => {
    const source = megabyteDocument();
    const coordinator = new DocumentPersistenceCoordinator({
      source,
      revision: "r0",
      write: async () => ({ revision: "r1" }),
      read: async () => ({ source, revision: "r0" }),
      classifyFailure: () => "terminal",
      reconcile: () => null,
      debounceMs: 60_000,
      maxWaitMs: 60_000,
    });
    coordinator.getDraftText();
    const edits = 120;
    const retained = retainedMiB(() => {
      for (let index = 0; index < edits; index += 1) {
        const at = ((index * 7_919) % 1_000) * 1_000 + 17;
        // The replacement is itself cut from a large string, as an editor may hand it over.
        const replacement = (`${index}`.padStart(8, "0") + source.slice(0, 200_000)).slice(3, 23);
        const outcome = coordinator.applyEdit({
          basedOnVersion: coordinator.getSnapshot().editVersion,
          patches: [{ start: at, end: at + 20, replacement }],
          history: "new",
        });
        expect(outcome.accepted).toBe(true);
        coordinator.getDraftText();
      }
      return coordinator.getSnapshot().canUndo;
    });
    // One retained version per edit would be about `edits` MiB.
    expect(retained).toBeLessThan(16);
    let undone = 0;
    while (coordinator.undo().applied) undone += 1;
    expect(undone).toBe(edits);
    expect(coordinator.getSnapshot().draftSource).toBe(source);
  });
});
