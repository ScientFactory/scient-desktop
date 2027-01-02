import { expect, it } from "vite-plus/test";
import { multiOwnerFixture } from "./inkMultiOwnerFixture";
import { allowsPartialEdits } from "./latexPartialProjectEdit";
import { assembleLatexProject, type VisualProject } from "./latexProjectContext";
import {
  commitProjectEdit,
  type ProjectReading,
  type ProjectSessions,
} from "./latexProjectTransaction";
import type { VisualProjectFile } from "./latexProjectVisual";
import { createLatexEditorSourceSnapshot, type LatexSourceEdit } from "./latexSourceEditPlan";

type Files = ReadonlyMap<string, VisualProjectFile>;

const ROOT =
  "\\documentclass{article}\r\n\\begin{document}\r\nStart.\r\n\r\n\\input{chapter}\r\n\r\nEnd.\r\n\\end{document}";

/** The chapter opened alone: where TeX runs is not known, so its includes stay as source. */
function partial(chapter: string, root?: string) {
  const f = multiOwnerFixture(root ?? ROOT, chapter);
  const name = root === undefined ? "chapter.tex" : "main.tex";
  const fragment = root === undefined;
  const assemble = (files: Files) =>
    assembleLatexProject(name, files, { absent: { has: (path) => !files.has(path) }, fragment });
  const read = (): ProjectReading => {
    const { files } = f.read();
    const project = assemble(files);
    const { source } = project.document;
    const { setupSource } = project.context;
    const editorSnapshot = createLatexEditorSourceSnapshot(
      source,
      files.get(name)!.contents,
      setupSource,
    );
    return { root: name, project, files, editorSnapshot };
  };
  const sessions: ProjectSessions = { lease: f.sessions.lease, assemble };
  const drafts = () => [f.root, f.chapter].map((lease) => lease.getSnapshot().draftSource);
  const write = (
    at: ProjectReading,
    edit: LatexSourceEdit,
    extra: Partial<Parameters<typeof commitProjectEdit>[1]> = {},
    owners = sessions,
  ) => commitProjectEdit(at, { ...extra, edit, snapshot: at.editorSnapshot }, owners);
  return { ...f, sessions, read, write, drafts, [Symbol.dispose]: f.dispose };
}

function replace(source: string, start: number, length: number, replacement: string) {
  const end = start + length;
  return {
    source,
    patches: [
      {
        start,
        end,
        expected: source.slice(start, end),
        replacement,
        ...(length ? {} : { insertionAffinity: start ? ("before" as const) : ("after" as const) }),
      },
    ],
  };
}

/** Types `text` at the bar, over `remove` characters before it. */
function type(marked: string, text: string, remove = 0) {
  const at = marked.indexOf("|");
  const source = marked.replace("|", "");
  const f = partial(source);
  const before = f.read();
  expect(before.project.document.source).toBe(source);
  expect(before.project.document.incomplete).toBe(true);
  const result = f.write(before, replace(source, at - remove, remove, text));
  return { f, before, source, at, result };
}

const withInclude = (body: string) => body + "\r\n\r\n\\input{other}\r\n";

it("edits prose beside an unresolved include, and undoes and redoes it in the same file", () => {
  const { f, before, source, at, result } = type(withInclude("A| sequence."), " real");
  using _ = f;
  if (!result.accepted) throw new Error(result.reason);
  const edited = source.slice(0, at) + " real" + source.slice(at);
  expect(f.drafts()).toEqual([ROOT, edited]);
  expect(result.writes.map(({ path }) => path)).toEqual(["chapter.tex"]);
  expect(result.reading.project).toEqual(f.read().project);
  // The request belongs to the version it was read from.
  expect(f.write(before, replace(source, at, 0, " real")).accepted).toBe(false);

  const undone = f.write(result.reading, result.inverseEdit!);
  if (!undone.accepted) throw new Error(undone.reason);
  expect(f.drafts()).toEqual([ROOT, source]);
  expect(undone.reading.project).toEqual(before.project);
  const redone = f.write(undone.reading, undone.inverseEdit!);
  if (!redone.accepted) throw new Error(redone.reason);
  expect(f.drafts()).toEqual([ROOT, edited]);
});

it.each([
  ["after the include", "\\input{other}\n\nA |sequence."],
  ["around math", "\\input{other}\n\nLet $x=1$ be |small and \\(y\\) large."],
  ["around formatting", "\\input{other}\n\nA \\emph{real} |sequence."],
  ["in a list", "\\input{other}\n\n\\begin{itemize}\n\\item One |thing.\n\\end{itemize}"],
  ["in a quotation", "\\input{other}\n\n\\begin{quote}\nOne |thing.\n\\end{quote}"],
  ["after a comment line", "\\input{other}\n\n% A note { here.\n\nOne |thing."],
  ["after a closed condition", "\\input{other}\n\n\\ifmmode a\\else b\\fi\n\nOne |thing."],
  ["after an accent", 'Na\\"i|ve. \n\n\\input{other}'],
  [
    "beside typographic signs",
    "\\input{other}\n\nA \u201creal\u201d \u2013 |sequence; it\u2019s here\u2026",
  ],
  ["in Hebrew", "\\input{other}\n\nשלום |עולם."],
])("takes and undoes a letter %s", (_, marked) => {
  const { f, source, result } = type(marked, "x");
  using _f = f;
  if (!result.accepted) throw new Error(result.reason);
  expect(f.drafts()[1]).toBe(marked.replace("|", "x"));
  expect(f.write(result.reading, result.inverseEdit!).accepted).toBe(true);
  expect(f.drafts()[1]).toBe(source);
});

it.each<[string, string, string, number?]>([
  ["the include's path", "A.\n\n\\input{ot|her}", "x"],
  ["an unclosed path across a blank line", "A.\n\n\\input{one\n\nt|wo}", "x"],
  ["a path without braces", "A.\n\n\\input oth|er", "x"],
  ["text in the include's own paragraph", "A.\n\n\\input{other} and |more.", "x"],
  ["a command", "A |b.\n\n\\input{other}", "\\input{b}"],
  ["a command name", "We \\LaTe|X.\n\n\\input{other}", "x"],
  ["text right after a command name", "We \\ldots| wait.\n\n\\input{other}", "x"],
  ["the space that ends a name", "We \\ldots |wait.\n\n\\input{other}", "", 1],
  ["text after an unknown command", "We \\mine a |b.\n\n\\input{other}", "x"],
  ["an argument", "We \\emph{a|b}.\n\n\\input{other}", "x"],
  ["an argument across a blank line", "\\mine{a\n\nb|c\n\n}\\input{other}", "x"],
  ["an optional argument", "See \\cite[p|.]{b}.\n\n\\input{other}", "x"],
  ["the letter under an accent", 'Na\\"|ive.\n\n\\input{other}', "x"],
  ["math", "Let $x|=1$.\n\n\\input{other}", "y"],
  ["display math", "\\[\nx|y\n\\]\n\n\\input{other}", "y"],
  ["an equation", "\\begin{equation}\nx|y\n\\end{equation}\n\\input{other}", "y"],
  ["a cell", "\\begin{tabular}{l}\na |b\n\\end{tabular}\n\\input{other}", "x"],
  ["code", "\\begin{verbatim}\na |b\n\\end{verbatim}\n\\input{other}", "x"],
  ["a comment", "A. % no|te\n\n\\input{other}", "x"],
  ["a skipped branch", "\\iffalse\n\na |b\n\n\\fi\n\n\\input{other}", "x"],
  ["a loop", "\\loop\n\na |b\n\n\\iftrue\\repeat\n\n\\input{other}", "x"],
  ["a blank line", "A.\n|\nB.\n\n\\input{other}", "x"],
  ["the last text of a paragraph", "A.\n\nB|\n\n\\input{other}", "", 1],
  ["a new paragraph", "A |b.\n\n\\input{other}", "\n\n"],
  ["formatting a word", "A b| c.\n\n\\input{other}", "\\textbf{b}", 1],
  ["a comment sign", "A |b.\n\n\\input{other}", "%"],
])("leaves every file alone for %s", (_, marked, text, remove) => {
  const { f, source, result } = type(marked, text, remove);
  using _f = f;
  expect(result.accepted).toBe(false);
  expect(f.drafts()).toEqual([ROOT, source]);
});

it("refuses every edit that takes more than one file, or checks the whole paper", () => {
  using f = partial(
    "Body.",
    ROOT.replace("\\end{document}", "\\ifdraft\\input{late}\\fi\r\n\\end{document}"),
  );
  const at = f.read();
  const { source, incomplete } = at.project.document;
  expect(incomplete).toBe(true);
  const before = f.drafts();
  const edit = replace(source, source.indexOf("ody"), 3, "ook");
  const main = before[0]!;
  const from = source.indexOf("tart");
  const to = source.indexOf("dy.");
  expect(f.write(at, edit, { acceptsProjection: () => true }).accepted).toBe(false);
  expect(
    f.write(at, {
      ...edit,
      root: { source: main, patches: [{ start: main.indexOf("End"), end: 0, replacement: "" }] },
    }).accepted,
  ).toBe(false);
  expect(
    f.write(at, { ...replace(source, from, to - from, ""), projectSelection: true }).accepted,
  ).toBe(false);
  expect(f.drafts()).toEqual(before);
  // The chapter's own text is still one file's, found through the paper that includes it.
  const result = f.write(at, edit);
  if (!result.accepted) throw new Error(result.reason);
  expect(f.drafts()).toEqual([main, "Book."]);
  expect(result.reading.project).toEqual(f.read().project);
  expect(f.write(result.reading, result.inverseEdit!).accepted).toBe(true);
  expect(f.drafts()).toEqual(before);
});

it("keeps text after an expanded include in step when its file is edited before it", () => {
  using f = partial(
    "Body.",
    ROOT.replace("\\end{document}", "\\ifdraft\\input{late}\\fi\r\n\\end{document}"),
  );
  const at = f.read();
  const { source } = at.project.document;
  const result = f.write(at, replace(source, source.indexOf("tart."), 4, "omething longer"));
  if (!result.accepted) throw new Error(result.reason);
  expect(result.reading.project).toEqual(f.read().project);
  expect(f.write(result.reading, result.inverseEdit!).accepted).toBe(true);
  expect(f.read().project).toEqual(at.project);
});

it("stays closed for a file shown twice and for a paper whose reading is not known", () => {
  const late = "\\ifdraft\\input{late}\\fi\r\n\\end{document}";
  using twice = partial(
    "Body.",
    ROOT.replace("\\end{document}", "\\input{chapter}\r\n\r\n" + late),
  );
  const at = twice.read();
  const { source } = at.project.document;
  expect(twice.write(at, replace(source, source.indexOf("ody"), 3, "ook")).accepted).toBe(false);

  using stray = partial("Body.\n\n\\fi\n\n\\input{other}");
  const reading = stray.read();
  expect(allowsPartialEdits(reading.project)).toBe(false);
  expect(stray.write(reading, replace(reading.project.document.source, 1, 0, "x")).accepted).toBe(
    false,
  );
});

it("still refuses after an outside edit, in any file the paper reads", () => {
  const { f, before, source } = type(withInclude("A| sequence."), "");
  using _ = f;
  f.chapter.change(source.replace("sequence", "series"), 0);
  expect(f.write(before, replace(source, 1, 0, "x")).accepted).toBe(false);
  expect(f.drafts()[1]).toBe(source.replace("sequence", "series"));
});

it.each<[string, (project: VisualProject) => VisualProject]>([
  [
    "looks for another file",
    ({ document, context }) => ({ document: { ...document, absent: ["new.tex"] }, context }),
  ],
  [
    "can be read whole",
    ({ document, context }) => ({ document: { ...document, incomplete: false }, context }),
  ],
  [
    "has other declarations",
    ({ document, context }) => ({
      document,
      context: { ...context, setupSource: context.setupSource + " " },
    }),
  ],
])("writes nothing when the paper the edit leaves %s", (_, change) => {
  using f = partial(withInclude("A sequence."));
  const at = f.read();
  const before = f.drafts();
  const edit = replace(at.project.document.source, 1, 0, "x");
  const altered = { ...f.sessions, assemble: (files: Files) => change(f.sessions.assemble(files)) };
  expect(f.write(at, edit, {}, altered).accepted).toBe(false);
  expect(f.drafts()).toEqual(before);
  expect(f.write(at, edit).accepted).toBe(true);
});

it("undoes the edit that made a project incomplete, and nothing under it", () => {
  using f = partial("Body.", ROOT);
  const whole = f.read();
  expect(whole.project.document.incomplete).toBe(false);
  const edit = (at: ProjectReading, from: string, to: string) => {
    const { source } = at.project.document;
    const result = f.write(at, replace(source, source.indexOf(from), from.length, to));
    if (!result.accepted) throw new Error(result.reason);
    return result;
  };
  const before = f.drafts();
  const first = edit(whole, "Start.", "\\emph{Start}.");
  const second = edit(first.reading, "End.", "\\input{\\next}");
  const at = second.reading;
  expect(at.project.document.incomplete).toBe(true);
  // The earlier edit changes a command, and leaves the project as incomplete as it is.
  const main = at.files.get("main.tex")!;
  const start = main.contents.indexOf("\\emph");
  const under = {
    source: at.project.document.source,
    patches: [],
    physical: [
      {
        path: "main.tex",
        documentId: main.owner!.documentId,
        source: main.contents,
        patches: [{ start, end: start + 12, expected: "\\emph{Start}", replacement: "Start" }],
      },
    ],
  };
  const edited = f.drafts();
  expect(f.write(at, under).accepted).toBe(false);
  expect(f.drafts()).toEqual(edited);

  const undone = f.write(at, second.inverseEdit!);
  if (!undone.accepted) throw new Error(undone.reason);
  expect(undone.reading.project).toEqual(first.reading.project);
  expect(f.write(undone.reading, first.inverseEdit!).accepted).toBe(true);
  expect(f.drafts()).toEqual(before);
});
