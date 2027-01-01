// oxlint-disable effecttsgo/node-builtin-import -- Static audit of the LaTeX editor's sources.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { expect, it } from "vite-plus/test";

const scient = NodeURL.fileURLToPath(new URL("..", import.meta.url));

function sources(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/u.test(entry.name) && !/\.(?:test|testkit|bench)\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });
}

/** The argument list of the call whose `(` is at `open`, or null when it does not close. */
function callArguments(source: string, open: number): string | null {
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === "(") depth += 1;
    else if (source[at] === ")" && (depth -= 1) === 0) return source.slice(open + 1, at);
  }
  return null;
}

// A key typed right after a command or a key that moves between fields reaches whatever has
// focus in that key's own task. Focus moved a frame or a timer later lets the next key land in
// the page, the menu or the field being left. Every such move goes through moveFocus
// (writing/menuCommand.ts), which focuses in the task, after the task's own renders.
const deferred = /\b(?:requestAnimationFrame|setTimeout|queueMicrotask)\s*\(/gu;
const focusing =
  /\.focus\s*\(|\bcommands\.focus\b|\b(?:moveFocus|openFieldNow|focusInlineField|delayedFocus)\b/u;

function lateFocus(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(deferred)) {
    const open = match.index + match[0].length - 1;
    const body = callArguments(source, open);
    if (body && focusing.test(body))
      found.push(`${match[0].slice(0, -1).trim()}: ${body.trim().split("\n")[0]!.slice(0, 80)}`);
  }
  return found;
}

it("finds focus moved a frame or a timer later", () => {
  const late = [
    "requestAnimationFrame(() => field.focus())",
    "requestAnimationFrame(() => {\n  editor.commands.focus();\n})",
    "window.setTimeout(() => { input?.focus({ preventScroll: true }); }, 0)",
    "queueMicrotask(() => view.focus())",
    "requestAnimationFrame(() => moveFocus(() => field))",
  ];
  expect(late.filter((source) => !lateFocus(source).length)).toEqual([]);
  const now = ["field.focus(); requestAnimationFrame(measure)", "setTimeout(() => save(), 50)"];
  expect(now.filter((source) => lateFocus(source).length)).toEqual([]);
});

it("keeps frame-late focus off the LaTeX editor's command paths", () => {
  const paths = ["latex", "writing", "keyboard"].flatMap((folder) =>
    sources(NodePath.join(scient, folder)),
  );
  paths.push(
    NodePath.join(scient, "results", "ResultPicker.tsx"),
    NodePath.join(scient, "results", "LatexResultPicker.tsx"),
  );
  const found = paths.flatMap((path) => {
    const relative = NodePath.relative(scient, path);
    return lateFocus(NodeFS.readFileSync(path, "utf8")).map((call) => `${relative}: ${call}`);
  });
  expect(found).toEqual([]);
});

// Tiptap's own focus command focuses a frame later; every LaTeX editor, and each of its
// inline fields, replaces it with one that focuses in the task.
it("gives every LaTeX editor the focus command that focuses in the task", () => {
  for (const file of ["latex/LatexVisualEditor.tsx", "latex/LatexInlineField.tsx"]) {
    const source = NodeFS.readFileSync(NodePath.join(scient, file), "utf8");
    const editors = source.match(/\buseEditor\s*\(/gu)?.length ?? 0;
    const given = source.match(/\bLatexFocusNow\b(?!\s*[,}]\s*from)/gu)?.length ?? 0;
    expect({ file, editors: editors > 0, given: given >= editors }).toEqual({
      file,
      editors: true,
      given: true,
    });
  }
});
