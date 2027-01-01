import { describe, expect, it } from "vite-plus/test";

import { normalizeSourceLineBreaks } from "./lineEndings.ts";
import { applyExactSourcePatches, exactSourcePatches } from "./sourceChange.ts";
import { SourceText } from "./sourceText.ts";

function random(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
  return { next, int: (max: number) => Math.floor(next() * max) };
}

const PARTS = ["word ", "\n", "\r\n", "\r", "😀", "שלום", "x".repeat(300), ""];

function generated(rng: ReturnType<typeof random>, parts: number): string {
  let value = "";
  for (let index = 0; index < parts; index += 1) value += PARTS[rng.int(PARTS.length)]!;
  return value;
}

/** The reference answers, computed from the flat string. */
function lineStarts(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    if (code === 13 && source.charCodeAt(index + 1) === 10) {
      index += 1;
      starts.push(index + 1);
    } else if (code === 10 || code === 13) starts.push(index + 1);
  }
  return starts;
}

function check(text: SourceText, source: string, rng: ReturnType<typeof random>): void {
  expect(text.toString()).toBe(source);
  expect(text.length).toBe(source.length);
  const starts = lineStarts(source);
  expect(text.lineCount).toBe(starts.length);
  expect(text.normalizedLength).toBe(normalizeSourceLineBreaks(source).length);
  for (let probe = 0; probe < 12; probe += 1) {
    const line = rng.int(starts.length);
    expect(text.lineStart(line)).toBe(starts[line]);
    const offset = starts[line]! + rng.int((starts[line + 1] ?? source.length + 1) - starts[line]!);
    const safe = Math.min(offset, source.length);
    if (safe > 0 && source[safe - 1] === "\r" && source[safe] === "\n") continue;
    expect(text.lineOf(safe)).toBe(line);
    const normalized = normalizeSourceLineBreaks(source.slice(0, safe)).length;
    expect(text.normalizedOffset(safe)).toBe(normalized);
    expect(text.sourceOffset(normalized)).toBe(safe);
    const end = Math.min(source.length, safe + rng.int(500));
    expect(text.slice(safe, end)).toBe(source.slice(safe, end));
  }
}

describe("SourceText", () => {
  // Batches, so that a busy CI runner stays well inside one test's time limit.
  it.each([1, 11, 21, 31, 41, 51])(
    "answers line, line-ending and normalized-offset questions like the flat string, from seed %i",
    (first) => {
      for (let seed = first; seed < first + 10; seed += 1) {
        const rng = random(seed);
        let source = generated(rng, 20 + rng.int(200));
        let text = SourceText.from(source);
        check(text, source, rng);
        for (let edit = 0; edit < 25; edit += 1) {
          const start = rng.int(source.length + 1);
          const end = Math.min(source.length, start + rng.int(400));
          let patches;
          try {
            patches = exactSourcePatches(source, [
              { start, end, replacement: generated(rng, rng.int(4)) },
            ]);
          } catch {
            continue;
          }
          source = applyExactSourcePatches(source, patches);
          // Half the versions never see the flat text, so pieces are the only truth.
          text = text.apply(patches, rng.next() < 0.5 ? source : undefined);
          check(text, source, rng);
        }
      }
    },
  );

  it("knows each line's own ending and which ending a typed break takes", () => {
    const text = SourceText.from("one\r\ntwo\nthree\rfour");
    expect([0, 1, 2, 3].map((line) => text.lineEndingOf(line))).toEqual(["\r\n", "\n", "\r", ""]);
    expect(text.insertionLineEnding(0)).toBe("\r\n");
    expect(text.insertionLineEnding(1)).toBe("\n");
    // The last line has no ending of its own; it follows the line before it.
    expect(text.insertionLineEnding(3)).toBe("\r");
    expect(SourceText.from("no breaks").insertionLineEnding(0)).toBe("\n");
  });

  it("shares untouched pieces between versions and rescans only near an edit", () => {
    const source = "paragraph text\r\n".repeat(64 * 1024);
    const text = SourceText.from(source);
    const pieces = (value: SourceText) =>
      (value as unknown as { readonly pieces: readonly { readonly text: string }[] }).pieces;
    const before = pieces(text);
    const offset = Math.floor(source.length / 2) - (Math.floor(source.length / 2) % 16);
    const edited = text.apply(
      exactSourcePatches(source, [{ start: offset, end: offset, replacement: "x" }]),
    );
    const after = pieces(edited);
    const reused = after.filter((piece) => before.includes(piece)).length;
    // At most the edited piece and its two neighbours are rebuilt.
    expect(after.length - reused).toBeLessThanOrEqual(3);
    expect(edited.slice(offset - 2, offset + 3)).toBe(
      source.slice(offset - 2, offset) + "x" + source.slice(offset, offset + 2),
    );
  });

  it("keeps a CRLF made across an edit edge as one line break", () => {
    const source = "a\r" + "b".repeat(5_000) + "\nc";
    let text = SourceText.from(source);
    // Deleting the b's joins the CR and the LF into one break.
    const patches = exactSourcePatches(source, [{ start: 2, end: 5_002, replacement: "" }]);
    text = text.apply(patches);
    expect(text.toString()).toBe("a\r\nc");
    expect(text.lineCount).toBe(2);
    expect(text.normalizedLength).toBe(3);
  });
});
