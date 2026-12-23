import { describe, expect, it } from "vite-plus/test";

import {
  applyExactSourcePatches,
  composeSourcePatches,
  composeSourcePatchSequence,
  diffSourceLines,
  diffSourceStrings,
  exactSourcePatches,
  invertSourcePatches,
  mapDocumentSelection,
  mapSourceOffset,
  rebaseSourcePatches,
  sourcePatchesReach,
  sourceStringChange,
  type ExactSourcePatch,
} from "./sourceChange.ts";
import { DocumentSourcePatchError, type DocumentSourcePatch } from "./sourcePatch.ts";

/** Deterministic generator, so a failure names the seed that reproduces it. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
  return {
    next,
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!,
  };
}

/** Pieces that exercise pairs a boundary must not split. */
const ALPHABET = ["a", "b", " ", "\n", "\r\n", "\r", "😀", "א", "$", "*"];

function text(rng: ReturnType<typeof random>, length: number): string {
  let value = "";
  for (let index = 0; index < length; index += 1) value += rng.pick(ALPHABET);
  return value;
}

/** A random valid boundary: never inside a CRLF or surrogate pair. */
function boundary(source: string, rng: ReturnType<typeof random>): number {
  for (;;) {
    const offset = rng.int(source.length + 1);
    if (offset === 0 || offset === source.length) return offset;
    const before = source.charCodeAt(offset - 1);
    const after = source.charCodeAt(offset);
    if (before === 13 && after === 10) continue;
    if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) continue;
    return offset;
  }
}

function randomPatches(source: string, rng: ReturnType<typeof random>): DocumentSourcePatch[] {
  const cuts = Array.from({ length: rng.int(4) * 2 }, () => boundary(source, rng)).toSorted(
    (left, right) => left - right,
  );
  const patches: DocumentSourcePatch[] = [];
  for (let index = 0; index + 1 < cuts.length; index += 2) {
    const start = cuts[index]!;
    const end = rng.next() < 0.3 ? start : cuts[index + 1]!;
    if (patches.at(-1)?.end === start && patches.at(-1)?.start === start && start === end) continue;
    patches.push({ start, end, replacement: text(rng, rng.int(4)) });
  }
  return patches;
}

/** Every boundary of every patch is safe in the text before and after. */
function safeEverywhere(before: string, patches: readonly ExactSourcePatch[]): boolean {
  const unsafe = (value: string, offset: number) => {
    if (offset <= 0 || offset >= value.length) return false;
    const left = value.charCodeAt(offset - 1);
    const right = value.charCodeAt(offset);
    return (
      (left === 13 && right === 10) ||
      (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff)
    );
  };
  return patches.every((patch) => !unsafe(before, patch.start) && !unsafe(before, patch.end));
}

describe("exact source patches", () => {
  it("validates, orders and minimizes a plan without splitting CRLF or surrogate pairs", () => {
    const source = "a\r\nb😀c";
    expect(exactSourcePatches(source, [{ start: 0, end: 3, replacement: "a\r\n" }])).toEqual([]);
    // Replacing "\r\n" with "\r\r\n" keeps the whole break as the change.
    const crlf = exactSourcePatches(source, [{ start: 1, end: 3, replacement: "\r\r\n" }]);
    expect(applyExactSourcePatches(source, crlf)).toBe("a\r\r\nb😀c");
    expect(safeEverywhere(source, crlf)).toBe(true);
    // The emoji is one character pair; changing its low half changes the whole pair.
    const emoji = exactSourcePatches(source, [{ start: 4, end: 6, replacement: "😁" }]);
    expect(emoji).toEqual([{ start: 4, end: 6, removed: "😀", replacement: "😁" }]);
    expect(() => exactSourcePatches(source, [{ start: 2, end: 2, replacement: "x" }])).toThrow(
      DocumentSourcePatchError,
    );
  });

  it("refuses to apply a patch to text it was not planned for", () => {
    expect(() =>
      applyExactSourcePatches("abc", [{ start: 0, end: 1, removed: "x", replacement: "y" }]),
    ).toThrow(DocumentSourcePatchError);
  });

  it("composes, inverts and rebases exactly over generated sequences", () => {
    for (let seed = 1; seed <= 2_000; seed += 1) {
      const rng = random(seed);
      const original = text(rng, rng.int(40));
      const first = exactSourcePatches(original, randomPatches(original, rng));
      const middle = applyExactSourcePatches(original, first);
      const second = exactSourcePatches(middle, randomPatches(middle, rng));
      const final = applyExactSourcePatches(middle, second);
      const composed = composeSourcePatches(first, second);
      expect(applyExactSourcePatches(original, composed), `seed ${seed}`).toBe(final);
      expect(applyExactSourcePatches(final, invertSourcePatches(composed)), `seed ${seed}`).toBe(
        original,
      );
      // Composed patches stay separated and ordered.
      for (let index = 1; index < composed.length; index += 1)
        expect(composed[index]!.start).toBeGreaterThan(composed[index - 1]!.end);

      // Two changes to the same text: rebasing either way meets at one result.
      const other = exactSourcePatches(original, randomPatches(original, rng));
      const firstOverOther = rebaseSourcePatches(first, other);
      const otherOverFirst = rebaseSourcePatches(other, first);
      expect(firstOverOther === null, `seed ${seed}`).toBe(otherOverFirst === null);
      if (firstOverOther !== null && otherOverFirst !== null) {
        const viaOther = applyExactSourcePatches(
          applyExactSourcePatches(original, other),
          firstOverOther,
        );
        const viaFirst = applyExactSourcePatches(middle, otherOverFirst);
        expect(viaOther, `seed ${seed}`).toBe(viaFirst);
      }
    }
  });

  it("composes long change sequences exactly, however they are grouped", () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const rng = random(seed);
      const texts = [text(rng, rng.int(60))];
      const steps: ExactSourcePatch[][] = [];
      const count = 1 + rng.int(40);
      while (steps.length < count) {
        const current = texts.at(-1)!;
        const previous = steps.at(-1);
        // Some steps undo the one before, so changes cancel inside a group.
        const step =
          previous !== undefined && rng.next() < 0.2
            ? invertSourcePatches(previous)
            : exactSourcePatches(current, randomPatches(current, rng));
        texts.push(applyExactSourcePatches(current, step));
        steps.push(step);
      }
      const all = composeSourcePatchSequence(steps);
      expect(applyExactSourcePatches(texts[0]!, all), `seed ${seed}`).toBe(texts.at(-1));
      expect(applyExactSourcePatches(texts.at(-1)!, invertSourcePatches(all))).toBe(texts[0]);
      expect(safeEverywhere(texts[0]!, all), `seed ${seed}`).toBe(true);
      for (let index = 1; index < all.length; index += 1)
        expect(all[index]!.start).toBeGreaterThan(all[index - 1]!.end);
      expect(all.every((patch) => patch.removed !== patch.replacement)).toBe(true);
      // Any sub-range, and any split of it composed pairwise, gives the same text.
      const from = rng.int(steps.length + 1);
      const to = from + rng.int(steps.length - from + 1);
      const split = from + rng.int(to - from + 1);
      const range = composeSourcePatchSequence(steps.slice(from, to));
      expect(applyExactSourcePatches(texts[from]!, range), `seed ${seed}`).toBe(texts[to]);
      const halves = composeSourcePatches(
        composeSourcePatchSequence(steps.slice(from, split)),
        composeSourcePatchSequence(steps.slice(split, to)),
      );
      expect(applyExactSourcePatches(texts[from]!, halves), `seed ${seed}`).toBe(texts[to]);
      let folded: ExactSourcePatch[] = [];
      for (const step of steps.slice(from, to)) folded = composeSourcePatches(folded, step);
      expect(applyExactSourcePatches(texts[from]!, folded), `seed ${seed}`).toBe(texts[to]);
    }
  });

  it("composes a run of changes and their undos to nothing", () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const rng = random(seed);
      let current = text(rng, 1 + rng.int(40));
      const forward: ExactSourcePatch[][] = [];
      for (let index = 0; index < 1 + rng.int(12); index += 1) {
        const step = exactSourcePatches(current, randomPatches(current, rng));
        current = applyExactSourcePatches(current, step);
        forward.push(step);
      }
      const back = forward.map((step) => invertSourcePatches(step)).toReversed();
      expect(composeSourcePatchSequence([...forward, ...back]), `seed ${seed}`).toEqual([]);
    }
  });

  it("joins line breaks that separate changes create, in either order", () => {
    // "\r" typed before an "\n", then text typed between them, then removed again.
    const original = "a\nb";
    const steps = [
      [{ start: 1, end: 1, removed: "", replacement: "\r" }],
      [{ start: 1, end: 3, removed: "\r\n", replacement: "\rx\n" }],
      [{ start: 1, end: 4, removed: "\rx\n", replacement: "\r\n" }],
      [{ start: 4, end: 4, removed: "", replacement: "\r\n" }],
    ];
    const all = composeSourcePatchSequence(steps);
    expect(applyExactSourcePatches(original, all)).toBe("a\r\nb\r\n");
    expect(safeEverywhere(original, all)).toBe(true);
    expect(composeSourcePatchSequence(steps.slice(1, 3))).toEqual([]);
  });

  it("refuses to rebase over overlapping text or a same-point insertion", () => {
    const inserted = [{ start: 2, end: 2, removed: "", replacement: "x" }];
    expect(
      rebaseSourcePatches(inserted, [{ start: 2, end: 2, removed: "", replacement: "y" }]),
    ).toBe(null);
    expect(
      rebaseSourcePatches(
        [{ start: 1, end: 3, removed: "bc", replacement: "" }],
        [{ start: 2, end: 4, removed: "cd", replacement: "Z" }],
      ),
    ).toBe(null);
    expect(
      rebaseSourcePatches(inserted, [{ start: 1, end: 3, removed: "bc", replacement: "" }]),
    ).toBe(null);
    // Touching ranges are independent; an insertion at an edge stays outside the range.
    expect(
      rebaseSourcePatches(
        [{ start: 1, end: 1, removed: "", replacement: "!" }],
        [{ start: 1, end: 3, removed: "bc", replacement: "BCD" }],
      ),
    ).toEqual([{ start: 1, end: 1, removed: "", replacement: "!" }]);
    expect(
      rebaseSourcePatches(
        [{ start: 3, end: 3, removed: "", replacement: "!" }],
        [{ start: 1, end: 3, removed: "bc", replacement: "BCD" }],
      ),
    ).toEqual([{ start: 4, end: 4, removed: "", replacement: "!" }]);
  });

  it("maps offsets and selections with explicit association", () => {
    const patches = [{ start: 2, end: 4, removed: "cd", replacement: "XYZ" }];
    expect(mapSourceOffset(patches, 1)).toBe(1);
    expect(mapSourceOffset(patches, 2, -1)).toBe(2);
    expect(mapSourceOffset(patches, 3, -1)).toBe(2);
    expect(mapSourceOffset(patches, 3, 1)).toBe(5);
    expect(mapSourceOffset(patches, 4)).toBe(5);
    expect(mapSourceOffset(patches, 6)).toBe(7);
    expect(mapDocumentSelection(patches, { anchor: 2, head: 4 })).toEqual({ anchor: 2, head: 5 });
    expect(mapDocumentSelection(patches, { anchor: 6, head: 6 })).toEqual({ anchor: 7, head: 7 });
  });
});

describe("source diffs", () => {
  it("finds the smallest single patch without splitting line endings or pairs", () => {
    for (let seed = 1; seed <= 1_000; seed += 1) {
      const rng = random(seed);
      const before = text(rng, rng.int(60));
      const after = applyExactSourcePatches(
        before,
        exactSourcePatches(before, randomPatches(before, rng)),
      );
      const patches = diffSourceStrings(before, after);
      expect(applyExactSourcePatches(before, patches), `seed ${seed}`).toBe(after);
      expect(safeEverywhere(before, patches), `seed ${seed}`).toBe(true);
      expect(patches.length <= 1).toBe(true);
    }
  });

  it("keeps separate changed lines separate and exact", () => {
    const lines = Array.from({ length: 2_000 }, (_, index) => `line ${index}\r\n`);
    const before = lines.join("");
    const changed = [...lines];
    changed[10] = "edited ten\r\n";
    changed[1_500] = "edited fifteen hundred\n";
    changed.splice(900, 0, "inserted\r\n");
    const after = changed.join("");
    const patches = diffSourceLines(before, after);
    expect(applyExactSourcePatches(before, patches)).toBe(after);
    expect(patches).toHaveLength(3);
    for (let seed = 1; seed <= 500; seed += 1) {
      const rng = random(seed);
      const source = text(rng, rng.int(80));
      const target = applyExactSourcePatches(
        source,
        exactSourcePatches(source, randomPatches(source, rng)),
      );
      expect(applyExactSourcePatches(source, diffSourceLines(source, target)), `seed ${seed}`).toBe(
        target,
      );
    }
  });

  it("falls back to one exact patch past its cost bound when no line is shared", () => {
    const before = Array.from({ length: 400 }, (_, index) => `a${index}\n`).join("");
    const after = Array.from({ length: 400 }, (_, index) => `b${index}\n`).join("");
    const patches = diffSourceLines(before, after, { maxCost: 10 });
    expect(patches).toHaveLength(1);
    expect(applyExactSourcePatches(before, patches)).toBe(after);
  });

  it("keeps scattered changes separate past the bound by anchoring on unique lines", () => {
    const rows = Array.from({ length: 10_000 }, (_, index) => `line ${index} initial`);
    const before = rows.join("\n");
    for (let index = 0; index < 1_250; index += 1) rows[index * 8] += " y";
    const after = rows.join("\n");
    const patches = diffSourceLines(before, after);
    expect(patches).toHaveLength(1_250);
    expect(applyExactSourcePatches(before, patches)).toBe(after);
    // An undo step on a line nobody changed survives the outside change.
    const local = exactSourcePatches(before, [
      {
        start: before.indexOf("line 2001 initial") + 17,
        end: before.indexOf("line 2001 initial") + 17,
        replacement: " x",
      },
    ]);
    expect(rebaseSourcePatches(local, patches)).not.toBeNull();
  });

  it("never anchors on repeated lines, and keeps a dense rewrite as one change", () => {
    const repeated = Array.from({ length: 3_000 }, (_, index) => (index % 2 ? "| a |\n" : "\n"));
    const flipped = repeated.map((line, index) => (index % 3 === 0 ? "| b |\n" : line));
    const patches = diffSourceLines(repeated.join(""), flipped.join(""), { maxCost: 10 });
    expect(patches).toHaveLength(1);
    expect(applyExactSourcePatches(repeated.join(""), patches)).toBe(flipped.join(""));
  });

  it("stays exact past the bound with moved, repeated and mixed-ending lines", () => {
    const LINES = ["x\n", "x\r\n", "y\r", "\n", "😀\n", "z"];
    for (let seed = 1; seed <= 1_500; seed += 1) {
      const rng = random(seed);
      const lines: string[] = [];
      for (let count = rng.int(30); count > 0; count -= 1)
        lines.push(rng.next() < 0.5 ? `u${rng.int(1_000)}\n` : rng.pick(LINES));
      const changed = [...lines];
      for (let edits = rng.int(8); edits > 0; edits -= 1) {
        const at = rng.int(changed.length + 1);
        const roll = rng.next();
        if (roll < 0.3) changed.splice(at, 1);
        else if (roll < 0.6)
          changed.splice(at, 0, rng.next() < 0.5 ? `n${rng.int(50)}\r\n` : rng.pick(LINES));
        else if (changed.length > 1) {
          // Move a line: unique anchors cross, and only an ordered run of them is kept.
          const [moved] = changed.splice(at % changed.length, 1);
          changed.splice(rng.int(changed.length + 1), 0, moved!);
        }
      }
      const before = lines.join("");
      const after = changed.join("");
      const patches = diffSourceLines(before, after, { maxCost: rng.int(3) });
      expect(applyExactSourcePatches(before, patches), `seed ${seed}`).toBe(after);
      expect(safeEverywhere(before, patches), `seed ${seed}`).toBe(true);
      for (let index = 1; index < patches.length; index += 1)
        expect(patches[index]!.start, `seed ${seed}`).toBeGreaterThan(patches[index - 1]!.end);
    }
  });
});

/** Whether an offset splits a CRLF or a surrogate pair. */
function splitsPairAt(value: string, offset: number): boolean {
  return !safeEverywhere(value, [{ start: offset, end: offset, removed: "", replacement: "" }]);
}

describe("source string changes", () => {
  it("is the smallest exact range whose edges split nothing, on either side", () => {
    for (let seed = 1; seed <= 3_000; seed += 1) {
      const rng = random(seed);
      const before = text(rng, rng.int(8));
      const after = rng.next() < 0.2 ? before : text(rng, rng.int(8));
      const { start, end, afterEnd } = sourceStringChange(before, after);
      const label = `seed ${seed}: ${JSON.stringify([before, after])}`;
      expect(before.slice(0, start) + after.slice(start, afterEnd) + before.slice(end), label).toBe(
        after,
      );
      for (const [value, offset] of [
        [before, start],
        [after, start],
        [before, end],
        [after, afterEnd],
      ] as const) {
        expect(splitsPairAt(value, offset), label).toBe(false);
      }
      // Every exact, safe range: none is smaller.
      let smallest = Number.POSITIVE_INFINITY;
      for (let from = 0; from <= Math.min(before.length, after.length); from += 1) {
        if (before.slice(0, from) !== after.slice(0, from)) break;
        for (let tail = 0; tail <= Math.min(before.length, after.length) - from; tail += 1) {
          if (before.slice(before.length - tail) !== after.slice(after.length - tail)) break;
          const to = before.length - tail;
          const toAfter = after.length - tail;
          if ([from, to].some((offset) => splitsPairAt(before, offset))) continue;
          if ([from, toAfter].some((offset) => splitsPairAt(after, offset))) continue;
          smallest = Math.min(smallest, to - from + (toAfter - from));
        }
      }
      expect(end - start + (afterEnd - start), label).toBe(smallest);
    }
  });

  it("gives equal texts an empty range at their end", () => {
    expect(sourceStringChange("a\r\nb", "a\r\nb")).toEqual({ start: 4, end: 4, afterEnd: 4 });
    expect(sourceStringChange("", "")).toEqual({ start: 0, end: 0, afterEnd: 0 });
  });

  it("keeps a typed CR before a CRLF small instead of rewriting the line ending", () => {
    // Older per-view helpers differed here; all views now take the same smallest range.
    expect(sourceStringChange("a\r\n", "a\r\r\n")).toEqual({ start: 1, end: 1, afterEnd: 2 });
    expect(diffSourceStrings("a\r\n", "a\r\r\n")).toEqual([
      { start: 1, end: 1, removed: "", replacement: "\r" },
    ]);
  });
});

describe("whether patches reach a text", () => {
  it("accepts exactly the patches that produce the text", () => {
    for (let seed = 1; seed <= 1_000; seed += 1) {
      const rng = random(seed);
      const before = text(rng, rng.int(40));
      const patches = exactSourcePatches(before, randomPatches(before, rng));
      const after = applyExactSourcePatches(before, patches);
      expect(sourcePatchesReach(before, patches, after), `seed ${seed}`).toBe(true);
      if (after.length === 0) continue;
      // The same length but one unit different anywhere: before, between or after the patches.
      const at = rng.int(after.length);
      const drifted = `${after.slice(0, at)}${after[at] === "x" ? "y" : "x"}${after.slice(at + 1)}`;
      expect(sourcePatchesReach(before, patches, drifted), `seed ${seed} at ${at}`).toBe(false);
    }
  });

  it("refuses patches that do not describe the text they start from", () => {
    const before = "one two three";
    const patch = { start: 4, end: 7, removed: "two", replacement: "2" };
    expect(sourcePatchesReach(before, [patch], "one 2 three")).toBe(true);
    expect(sourcePatchesReach(before, [{ ...patch, removed: "tw" }], "one 2 three")).toBe(false);
    expect(sourcePatchesReach("one TWO three", [patch], "one 2 three")).toBe(false);
    expect(
      sourcePatchesReach(
        before,
        [
          { start: 8, end: 13, removed: "three", replacement: "3" },
          { start: 4, end: 7, removed: "two", replacement: "2" },
        ],
        "one 2 3",
      ),
    ).toBe(false);
    expect(sourcePatchesReach(before, [{ ...patch, end: 99 }], "one 2 three")).toBe(false);
    expect(sourcePatchesReach(before, [], before)).toBe(true);
    expect(sourcePatchesReach(before, [], "one two thref")).toBe(false);
  });
});
