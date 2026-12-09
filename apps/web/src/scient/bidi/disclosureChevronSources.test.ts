// @effect-diagnostics nodeBuiltinImport:off -- reads component source text.
// A down chevron turned a quarter turn (`-rotate-90`) to mark a closed section must turn the other
// way right to left (`rtl:rotate-90`); the icon direction rule cannot do it, as the icon rotates.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { expect, it } from "vite-plus/test";

const sourceRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);

function componentFiles(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return componentFiles(path);
    return entry.name.endsWith(".tsx") && !entry.name.includes(".test.") ? [path] : [];
  });
}

it("gives every quarter-turned down chevron its right-to-left turn", () => {
  const missing: string[] = [];
  for (const file of componentFiles(sourceRoot)) {
    const source = NodeFS.readFileSync(file, "utf8");
    for (const match of source.matchAll(/<ChevronDownIcon\b[\s\S]*?\/>/gu)) {
      if (match[0].includes("-rotate-90") && !match[0].includes("rtl:rotate-90")) {
        const line = source.slice(0, match.index).split("\n").length;
        missing.push(`${NodePath.relative(sourceRoot, file)}:${line}`);
      }
    }
  }
  expect(missing).toEqual([]);
});

// A right arrow tilted up ("Read more ↗") marks a page that opens elsewhere, like the arrow-up-right
// icon that the icon direction rule mirrors; the rule skips rotated icons, so the tilt itself turns
// to the other diagonal right to left (`rtl:-rotate-135`).
it("tilts every diagonal arrow toward the reading direction", () => {
  const missing: string[] = [];
  for (const file of componentFiles(sourceRoot)) {
    const source = NodeFS.readFileSync(file, "utf8");
    for (const match of source.matchAll(/<ArrowRightIcon\b[\s\S]*?\/>/gu)) {
      if (match[0].includes("-rotate-45") && !match[0].includes("rtl:-rotate-135")) {
        const line = source.slice(0, match.index).split("\n").length;
        missing.push(`${NodePath.relative(sourceRoot, file)}:${line}`);
      }
    }
  }
  expect(missing).toEqual([]);
});
