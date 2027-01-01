// oxlint-disable effecttsgo/node-builtin-import -- Static audit of the app's style sources.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { expect, it } from "vite-plus/test";

const root = NodeURL.fileURLToPath(new URL("../..", import.meta.url));

function sources(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.(?:tsx?|css)$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

// Universal sibling selectors restyle following siblings on every insertion, making Enter costly in
// long documents. Use :not(:first-child) for equivalent separators without that invalidation.
const universalSibling = /\[&>\*\+\*\]|\*\s*[+~]\s*\*/u;
it("keeps universal sibling selectors out of app styles", () => {
  expect(scan().universalSibling).toEqual([]);
});

// In Chromium, a :has() anchored on body, html or :root made each keystroke in a controlled
// textarea restyle the whole document. Key such styles off an attribute on a small element.
// A source heuristic, not a CSS parser: it does not follow native nesting.
const rootHas =
  /(?<![\w.#-])(?:html|body|:root)(?:\[[^\]]*\]|[.#][\w-]+|:(?!has\()[\w-]+(?:\([^()]*\))?)*:has\(/u;

it("keeps :has() off the document root", () => {
  expect(
    ["body:has(.a) .b", "html:has(.a)", ":root:has(.a)", "body.x:hover:has(.a) .b"].filter(
      (selector) => !rootHas.test(selector),
    ),
  ).toEqual([]);
  expect(
    [".body:has(.a)", "#body:has(.a)", "tbody:has(.a)"].filter((s) => rootHas.test(s)),
  ).toEqual([]);
  expect(scan().rootHas).toEqual([]);
});

// In Chromium, a sibling :has(+ …) or :has(~ …) restyled every top-level LaTeX block on each
// block insertion: half the cost of showing a long document. Mark the block from the editor.
// A relative selector starts with + or ~, first in :has() or after a comma at its top level.
const siblingHas = /:has\(\s*(?:(?:[^()]|\([^()]*\))*,\s*)?[+~]/u;

it("keeps sibling :has() out of Scient styles", () => {
  const sibling = ["p:has(+ .a)", "p:has( ~ .a)", "p:has(> em, + .a)", "p:has(:is(.a, .b), ~ .c)"];
  expect(sibling.filter((selector) => !siblingHas.test(selector))).toEqual([]);
  const other = ["p:has(> .a)", "p:has(.a + .b)", "p:has(:is(.a, .b) + .c)", "p:has(.a, .b ~ .c)"];
  expect(other.filter((selector) => siblingHas.test(selector))).toEqual([]);
  expect(scan().siblingHas).toEqual([]);
});

// One walk for the three checks, made by whichever check runs first. The universal sibling
// check reads the original text; the :has() checks read it without comments.
let scanned: { universalSibling: string[]; rootHas: string[]; siblingHas: string[] } | undefined;
function scan() {
  if (scanned) return scanned;
  const result = {
    universalSibling: [] as string[],
    rootHas: [] as string[],
    siblingHas: [] as string[],
  };
  const scient = NodePath.join(root, "scient") + NodePath.sep;
  for (const path of sources(root)) {
    const text = NodeFS.readFileSync(path, "utf8");
    const relative = NodePath.relative(root, path);
    if (universalSibling.test(text)) result.universalSibling.push(relative);
    const stripped = text.replace(/\/\*[\s\S]*?\*\//gu, "");
    if (rootHas.test(stripped)) result.rootHas.push(relative);
    if (path.startsWith(scient) && siblingHas.test(stripped)) result.siblingHas.push(relative);
  }
  return (scanned = result);
}
