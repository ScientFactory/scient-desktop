// oxlint-disable effecttsgo/node-builtin-import -- reads component source text.
// An arrow character does not turn around by itself right to left. Placed between two items of the
// interface ("head → base", "→ link"), it carries `data-layout-arrow`, which mirrors it with them
// like the arrow icons (scient-interface-direction.css). Joining values in text ("1.2.0 → 1.3.0"),
// it is built with `arrowSequence`, or its element reads left to right (`data-own-direction="ltr"`
// or `dir="ltr"`).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { expect, it } from "vite-plus/test";

const sourceRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);

const EXEMPT_FILES = new Set([
  // Keyboard chords sit in a `<kbd>` group, which reads left to right in every interface.
  "components/settings/ShortcutRow.tsx",
  // Style changes go to the agent as context; the interface shows only their count.
  "lib/composerContextRecords.ts",
  // The LaTeX editor reads left to right in every language, and this error also reaches logs.
  "scient/latex/latexProjectVisual.ts",
]);

// Values joined by an arrow in a template or a join; catalog messages are checked on their own
// (hebrewCatalogBidi.scient.test.ts).
const JOINED_BY_ARROW = /(?:\}\s*[→←]\s*\$?\{|join\("\s*[→←]\s*"\))/gu;
const CATALOG_MESSAGE = /\b(?:gt|msg)(?:\(\{[^)]*\}\))?`/u;

// An arrow that is an element's whole text, or that only a variable follows: not sentence text.
const LAYOUT_ARROW = /(?:>[ \t]*[→←][ \t]*(?:<|\{)|^[ \t]*[→←][ \t]*(?:\{.*)?$)/gmu;

function componentFiles(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return componentFiles(path);
    return /\.tsx?$/u.test(entry.name) && !entry.name.includes(".test.") ? [path] : [];
  });
}

/** The source from the second opening tag before `index`: the arrow's element and its parent. */
function enclosingTags(source: string, index: number) {
  let start = index;
  for (let found = 0; found < 2 && start > 0;) {
    start = source.lastIndexOf("<", start - 1);
    if (start < 0) return source.slice(0, index);
    if (source[start + 1] !== "/") found += 1;
  }
  return source.slice(start, index);
}

// Rotated icons need an explicit RTL turn because the shared mirror rule skips them.
const rotatedIcons = [
  [/<ChevronDownIcon\b[\s\S]*?\/>/gu, "-rotate-90", "rtl:rotate-90"],
  [/<ArrowRightIcon\b[\s\S]*?\/>/gu, "-rotate-45", "rtl:-rotate-135"],
] as const;

it("keeps layout arrows, chevrons and diagonal arrows pointing along the line", () => {
  const unmarked: string[] = [];
  for (const file of componentFiles(sourceRoot)) {
    const relative = NodePath.relative(sourceRoot, file);
    const source = NodeFS.readFileSync(file, "utf8");
    const lineOf = (index: number) => source.slice(0, index).split("\n").length;
    if (relative.endsWith(".tsx")) {
      for (const [icon, turn, mirror] of rotatedIcons) {
        for (const match of source.matchAll(icon)) {
          // A disclosure mirrors only while collapsed. Both directions point down when expanded.
          const mirrorsCollapsed =
            turn === "-rotate-90" &&
            match[0].includes("rtl:group-aria-[expanded=false]/limits:rotate-90") &&
            match[0].includes("group-aria-expanded/limits:rotate-0");
          if (match[0].includes(turn) && !match[0].includes(mirror) && !mirrorsCollapsed) {
            unmarked.push(`${relative}:${lineOf(match.index)} missing ${mirror}`);
          }
        }
      }
    }
    if (EXEMPT_FILES.has(relative)) continue;
    if (relative.endsWith(".tsx")) {
      for (const match of source.matchAll(LAYOUT_ARROW)) {
        const tags = enclosingTags(source, match.index + 1);
        if (/data-layout-arrow|data-own-direction="ltr"|\bdir="ltr"/u.test(tags)) continue;
        unmarked.push(`${relative}:${lineOf(match.index + 1)}`);
      }
    }
    for (const match of source.matchAll(JOINED_BY_ARROW)) {
      const lineStart = source.lastIndexOf("\n", match.index) + 1;
      const lineEnd = source.indexOf("\n", match.index);
      const line = source.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
      if (CATALOG_MESSAGE.test(line) || /^\s*(?:\/\/|\*)/u.test(line)) continue;
      if (
        relative.endsWith(".tsx") &&
        /\bdir="ltr"|data-own-direction="ltr"/u.test(enclosingTags(source, match.index))
      ) {
        continue;
      }
      unmarked.push(`${relative}:${lineOf(match.index)}`);
    }
  }
  expect(unmarked).toEqual([]);
});
