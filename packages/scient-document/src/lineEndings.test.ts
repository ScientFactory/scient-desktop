import { describe, expect, it } from "vite-plus/test";

import {
  normalizedEditsFromSourcePatches,
  normalizeSourceLineBreaks,
  sourcePatchesFromNormalizedEdits,
} from "./lineEndings.ts";
import {
  applyExactSourcePatches,
  exactSourcePatches,
  invertSourcePatches,
  type ExactSourcePatch,
} from "./sourceChange.ts";
import { applyDocumentSourcePatches } from "./sourcePatch.ts";
import { SourceText } from "./sourceText.ts";

/** What a single-line-ending editor does to its own text. */
function applyNormalized(
  text: string,
  edits: readonly { start: number; end: number; text: string }[],
): string {
  let output = "";
  let cursor = 0;
  for (const edit of edits.toSorted((left, right) => left.start - right.start)) {
    output += text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return output + text.slice(cursor);
}

describe("Source editor line endings", () => {
  const source = "# Title\r\n\r\nFirst line\r\nsecond line\nthird\n";

  it("keeps every untouched line ending when the editor shows only LF", () => {
    const shown = normalizeSourceLineBreaks(source);
    const at = shown.indexOf("second");
    const edits = [{ start: at, end: at + "second".length, text: "2nd" }];
    const patches = sourcePatchesFromNormalizedEdits(source, edits);
    const next = applyDocumentSourcePatches(source, patches);
    expect(next).toBe("# Title\r\n\r\nFirst line\r\n2nd line\nthird\n");
    expect(normalizeSourceLineBreaks(next)).toBe(applyNormalized(shown, edits));
  });

  it("writes a typed line break with the ending of the line it lands on", () => {
    const shown = normalizeSourceLineBreaks(source);
    const crlfLine = shown.indexOf("First") + "First".length;
    const lfLine = shown.indexOf("third") + "third".length;
    const next = applyDocumentSourcePatches(
      source,
      sourcePatchesFromNormalizedEdits(source, [
        { start: crlfLine, end: crlfLine, text: "\n" },
        { start: lfLine, end: lfLine, text: "\nfourth" },
      ]),
    );
    expect(next).toBe("# Title\r\n\r\nFirst\r\n line\r\nsecond line\nthird\nfourth\n");
  });

  it("deletes a whole CRLF when the editor deletes its LF", () => {
    const shown = normalizeSourceLineBreaks(source);
    const join = shown.indexOf("First line") + "First line".length;
    const next = applyDocumentSourcePatches(
      source,
      sourcePatchesFromNormalizedEdits(source, [{ start: join, end: join + 1, text: " " }]),
    );
    expect(next).toBe("# Title\r\n\r\nFirst line second line\nthird\n");
  });

  it("maps random editor edits on mixed files to exact source edits", () => {
    let state = 7;
    const rand = (max: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state % max;
    };
    let current = "a\r\nb\nc\rd\r\n😀\n";
    for (let round = 0; round < 2_000; round += 1) {
      const text = SourceText.from(current);
      const shown = normalizeSourceLineBreaks(current);
      const start = rand(shown.length + 1);
      const end = Math.min(shown.length, start + rand(4));
      // Editors never split a surrogate pair.
      if (/[\uDC00-\uDFFF]/u.test(shown[start] ?? "") || /[\uDC00-\uDFFF]/u.test(shown[end] ?? ""))
        continue;
      const inserted = ["", "x", "\n", "y\nz", "😀"][rand(5)]!;
      const edit = { start, end, text: inserted };
      const next = applyDocumentSourcePatches(
        current,
        sourcePatchesFromNormalizedEdits(text, [edit]),
      );
      expect(normalizeSourceLineBreaks(next), `round ${round}`).toBe(
        applyNormalized(shown, [edit]),
      );
      // Every line break outside the edit keeps its exact bytes.
      const before = current.slice(0, text.sourceOffset(start));
      expect(next.startsWith(before), `round ${round}`).toBe(true);
      current = next;
    }
  });

  it("shows source patches to the editor without changing its line count", () => {
    const base = "one\r\ntwo\nthree\r\n";
    const cases = [
      // Joining a CR to an existing LF makes one CRLF break, not two.
      exactSourcePatches(base, [{ start: 3, end: 5, replacement: "" }]),
      exactSourcePatches("ab\ncd", [{ start: 2, end: 2, replacement: "\r" }]),
      exactSourcePatches(base, [{ start: 9, end: 9, replacement: "inserted\r\n" }]),
    ];
    const sources = [base, "ab\ncd", base];
    cases.forEach((patches, index) => {
      const before = sources[index]!;
      const after = applyExactSourcePatches(before, patches);
      const edits = normalizedEditsFromSourcePatches(before, patches);
      expect(applyNormalized(normalizeSourceLineBreaks(before), edits)).toBe(
        normalizeSourceLineBreaks(after),
      );
    });
  });

  it("keeps a lone CR and the LF after it apart when the text between them goes", () => {
    const source = "x\ra\nb";
    // Deleting "a" in the editor leaves an empty line, so the source keeps three lines.
    const deleted = applyDocumentSourcePatches(
      source,
      sourcePatchesFromNormalizedEdits(source, [{ start: 2, end: 3, text: "" }]),
    );
    expect(deleted).toBe("x\r\r\nb");
    expect(SourceText.from(deleted).lineCount).toBe(3);
    // Enter just after the CR: the typed break becomes CRLF rather than joining it.
    const entered = applyDocumentSourcePatches(
      source,
      sourcePatchesFromNormalizedEdits(source, [{ start: 2, end: 2, text: "\n" }]),
    );
    expect(normalizeSourceLineBreaks(entered)).toBe("x\n\na\nb");
    // The same deletion made elsewhere joins the breaks, and the editor loses that line.
    const outside = exactSourcePatches(source, [{ start: 2, end: 3, replacement: "" }]);
    const edits = normalizedEditsFromSourcePatches(source, outside);
    expect(applyNormalized("x\na\nb", edits)).toBe("x\nb");
  });
});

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

type Random = ReturnType<typeof random>;
const PIECES = ["a", "b", "\n", "\r", "\r\n", "\r\r", "\n\n", "😀", " "];

function mixedSource(rng: Random): string {
  let text = rng.next() < 0.2 ? "\uFEFF" : "";
  for (let length = rng.int(14); length > 0; length -= 1) text += rng.pick(PIECES);
  // Some files end in a lone CR.
  return rng.next() < 0.2 ? text + "\r" : text;
}

/** Offsets in `text` an editor can use: never inside a surrogate pair (nor a CRLF, for source). */
function cuts(text: string, rng: Random, count: number): number[] {
  const offsets: number[] = [];
  for (let attempt = 0; offsets.length < count && attempt < count * 8; attempt += 1) {
    const offset = rng.int(text.length + 1);
    const before = text.charCodeAt(offset - 1);
    const after = text.charCodeAt(offset);
    if (before >= 0xd800 && before <= 0xdbff) continue;
    if (before === 13 && after === 10) continue;
    offsets.push(offset);
  }
  return offsets.toSorted((left, right) => left - right);
}

function applyEach(text: string, patches: readonly ExactSourcePatch[]): string {
  return applyExactSourcePatches(text, patches);
}

describe("line endings across normalized and exact views", () => {
  const INSERTED = ["", "x", "\n", "\n\n", "y\r\nz", "\r", "😀", "\nq\n"];

  it("turns editor edits into source text whose normalized form is the editor's", () => {
    for (let seed = 1; seed <= 3_000; seed += 1) {
      const rng = random(seed);
      const source = mixedSource(rng);
      const shown = normalizeSourceLineBreaks(source);
      const offsets = cuts(shown, rng, rng.int(5) * 2);
      const edits: { start: number; end: number; text: string }[] = [];
      for (let index = 0; index + 1 < offsets.length; index += 2) {
        // Some edits touch the one before, some are insertions.
        const start = rng.next() < 0.3 && edits.length > 0 ? edits.at(-1)!.end : offsets[index]!;
        const end = rng.next() < 0.3 ? start : Math.max(start, offsets[index + 1]!);
        if (edits.length > 0 && start < edits.at(-1)!.end) continue;
        edits.push({ start, end, text: rng.pick(INSERTED) });
      }
      const text = SourceText.from(source);
      const patches = sourcePatchesFromNormalizedEdits(text, edits);
      const next = applyDocumentSourcePatches(source, patches);
      const expected = applyNormalized(
        shown,
        edits.map((edit) => ({ ...edit, text: normalizeSourceLineBreaks(edit.text) })),
      );
      expect(normalizeSourceLineBreaks(next), `seed ${seed}`).toBe(expected);
      // Patches cover only the edited text: untouched endings keep their bytes.
      const edges = new Set(
        edits.flatMap((edit) => [text.sourceOffset(edit.start), text.sourceOffset(edit.end)]),
      );
      for (const patch of patches) {
        expect(edges.has(patch.start) && edges.has(patch.end), `seed ${seed}`).toBe(true);
      }
      // Exact undo restores every byte.
      const exact = exactSourcePatches(source, patches);
      expect(applyEach(next, invertSourcePatches(exact)), `seed ${seed}`).toBe(source);
      // The other direction agrees: an editor shown this change ends at the same text.
      const shownBack = applyNormalized(shown, normalizedEditsFromSourcePatches(text, exact));
      expect(shownBack, `seed ${seed}`).toBe(expected);
    }
  });

  it("shows exact source changes to the editor as edits that give the normalized result", () => {
    const REPLACEMENTS = ["", "x", "\r", "\n", "\r\n", "\n\r", "a\r", "\nb", "😀"];
    for (let seed = 1; seed <= 3_000; seed += 1) {
      const rng = random(seed);
      const source = mixedSource(rng);
      const offsets = cuts(source, rng, rng.int(5) * 2);
      const planned: { start: number; end: number; replacement: string }[] = [];
      for (let index = 0; index + 1 < offsets.length; index += 2) {
        const start = offsets[index]!;
        if (planned.length > 0 && start <= planned.at(-1)!.end) continue;
        const end = rng.next() < 0.3 ? start : offsets[index + 1]!;
        planned.push({ start, end, replacement: rng.pick(REPLACEMENTS) });
      }
      const exact = exactSourcePatches(source, planned);
      const after = applyEach(source, exact);
      const text = SourceText.from(source);
      const edits = normalizedEditsFromSourcePatches(text, exact);
      expect(applyNormalized(normalizeSourceLineBreaks(source), edits), `seed ${seed}`).toBe(
        normalizeSourceLineBreaks(after),
      );
      for (let index = 1; index < edits.length; index += 1)
        expect(edits[index]!.start, `seed ${seed}`).toBeGreaterThan(edits[index - 1]!.end);
      // Widening takes at most the CR before and the LF after each change.
      for (const edit of edits) {
        const covering = exact.filter(
          (patch) =>
            text.normalizedOffset(patch.start) <= edit.end &&
            text.normalizedOffset(patch.end) >= edit.start,
        );
        expect(covering.length, `seed ${seed}`).toBeGreaterThan(0);
        expect(edit.start, `seed ${seed}`).toBeGreaterThanOrEqual(
          text.normalizedOffset(covering[0]!.start) - 1,
        );
        expect(edit.end, `seed ${seed}`).toBeLessThanOrEqual(
          text.normalizedOffset(covering.at(-1)!.end) + 1,
        );
      }
    }
  });
});
