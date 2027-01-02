import { expect, it, vi } from "vite-plus/test";
import { multiOwnerFixture } from "./inkMultiOwnerFixture";
import { assembleLatexProject } from "./latexProjectContext";
import {
  commitProjectEdit,
  type ProjectReading,
  type ProjectSessions,
} from "./latexProjectTransaction";
import {
  createLatexEditorSourceSnapshot,
  type LatexOwnedSourcePatch,
  type LatexSourceEdit,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";

type Fixture = ReturnType<typeof multiOwnerFixture>;

const ROOT =
  "\\documentclass{article}\r\n\\begin{document}\r\nStart.\r\n\r\n\\input{chapter}\r\n\r\nEnd.\r\n\\end{document}";

const drafts = (f: Fixture) => [f.root, f.chapter].map((lease) => lease.getSnapshot().draftSource);
const reading = (f: Fixture): ProjectReading => {
  const { document, context, files, editorSnapshot } = f.read();
  return { root: "main.tex", project: { document, context }, files, editorSnapshot };
};
const fresh = (files: ProjectReading["files"]) =>
  assembleLatexProject("main.tex", files, { absent: { has: (path) => !files.has(path) } });

function patch(source: string, from: string, to: string): LatexOwnedSourcePatch {
  const start = source.indexOf(from);
  expect(start).toBeGreaterThanOrEqual(0);
  return { start, end: start + from.length, expected: from, replacement: to };
}

/** One request per way an edit reaches the writer, with the drafts it must leave. */
const edits: Record<
  string,
  (at: ProjectReading) => { request: Partial<LatexVisualEditRequest>; drafts: string[] }
> = {
  "a command in a chapter": ({ project: { document } }) => ({
    request: {
      edit: {
        source: document.source,
        patches: [patch(document.source, "Body.", "\\emph{Body}.")],
      },
    },
    drafts: [ROOT, "\\emph{Body}."],
  }),
  "the root and a chapter": ({ project: { document } }) => ({
    request: {
      edit: {
        source: document.source,
        patches: [patch(document.source, "Body.", "\\x{}")],
        root: {
          source: ROOT,
          patches: [
            patch(ROOT, "\\begin{document}", "\\newcommand{\\x}{Body.}\r\n\\begin{document}"),
          ],
        },
      },
    },
    drafts: [
      ROOT.replace("\\begin{document}", "\\newcommand{\\x}{Body.}\r\n\\begin{document}"),
      "\\x{}",
    ],
  }),
  "a selection across the include": ({ project: { document } }) => {
    const { source } = document;
    const from = source.indexOf("Start.") + 2;
    const to = source.indexOf("Body.") + 2;
    return {
      request: {
        edit: {
          source,
          projectSelection: true,
          patches: [
            { start: from, end: to, expected: source.slice(from, to), replacement: "op. " },
          ],
        },
      },
      drafts: [ROOT.replace("Start.\r\n\r\n", "Stop. "), "dy."],
    };
  },
  "an insertion that checks the paper": ({ project: { document } }) => ({
    request: {
      edit: { source: document.source, patches: [patch(document.source, "Body.", "Body: $x$.")] },
      acceptsProjection: (source) => source.includes("Body: $x$."),
    },
    drafts: [ROOT, "Body: $x$."],
  }),
};

it.each(Object.keys(edits))("writes, undoes and redoes %s, reading each result once", (name) => {
  using f = multiOwnerFixture(ROOT);
  const first = reading(f);
  const original = drafts(f);
  const { request, drafts: edited } = edits[name]!(first);
  let at = first;
  const write = (edit: LatexSourceEdit, extra: Partial<LatexVisualEditRequest> = {}) => {
    f.assemblies.length = 0;
    const result = commitProjectEdit(
      at,
      { ...extra, edit, snapshot: at.editorSnapshot },
      f.sessions,
    );
    if (!result.accepted) throw new Error(result.reason);
    // The reading that was checked is the one that was written, and the one returned.
    expect(f.assemblies).toEqual([drafts(f)]);
    expect([...result.reading.files.values()].map(({ contents }) => contents)).toEqual(drafts(f));
    expect(result.reading.files).toEqual(f.read().files);
    expect(result.reading.project).toEqual(fresh(result.reading.files));
    at = result.reading;
    if (!result.inverseEdit) throw new Error("Missing inverse");
    return result.inverseEdit;
  };
  const undo = write(request.edit!, request);
  expect(drafts(f)).toEqual(edited);
  const redo = write(undo);
  expect(drafts(f)).toEqual(original);
  write(redo);
  expect(drafts(f)).toEqual(edited);
});

it("shifts a literal paragraph without assembling the project", () => {
  using f = multiOwnerFixture(ROOT, "First.\r\n\r\nBody.\r\n");
  const at = reading(f);
  const { source, spans } = at.project.document;
  const owned = patch(source, "Body", "Main body");
  const span = spans.find(({ path }) => path === "chapter.tex")!;
  const file = at.files.get("chapter.tex")!;
  const result = commitProjectEdit(
    at,
    {
      snapshot: at.editorSnapshot,
      edit: { source, patches: [owned] },
      paragraph: { from: owned.start, to: owned.start + "Body.".length },
      expectedTarget: {
        ...file.owner!,
        path: "chapter.tex",
        revision: file.revision,
        occurrence: span.occurrence,
        start: owned.start - span.from,
        end: owned.end - span.from,
      },
    },
    f.sessions,
  );
  if (!result.accepted) throw new Error(result.reason);
  expect(result.reusedAssembly).toBe(true);
  expect(f.assemblies).toEqual([]);
  expect(drafts(f)).toEqual([ROOT, "First.\r\n\r\nMain body.\r\n"]);
  expect(result.reading.project).toEqual(fresh(result.reading.files));
});

const both = (at: ProjectReading, root: LatexOwnedSourcePatch): LatexVisualEditRequest => ({
  snapshot: at.editorSnapshot,
  edit: {
    source: at.project.document.source,
    patches: [patch(at.project.document.source, "Body.", "Text.")],
    root: { source: ROOT, patches: [root] },
  },
});
const rootOnly = (at: ProjectReading): LatexVisualEditRequest => ({
  snapshot: at.editorSnapshot,
  edit: {
    source: at.project.document.source,
    patches: [patch(at.project.document.source, "Start.", "Begin.")],
  },
});

it.each<[string, (f: Fixture, at: ProjectReading) => LatexVisualEditRequest]>([
  [
    "a file it does not write changed since",
    (f, at) => {
      f.chapter.change("Body!", 0);
      return rootOnly(at);
    },
  ],
  [
    "a file changed away and back",
    (f, at) => {
      f.root.change("Other", 0);
      f.root.change(ROOT, 1);
      return rootOnly(at);
    },
  ],
  [
    "a file it does not write changed away and back",
    (f, at) => {
      f.chapter.change("Other", 0);
      f.chapter.change("Body.", 1);
      return rootOnly(at);
    },
  ],
  [
    "a file it writes moved and the project has not read it there",
    (f, at) => {
      const target = { ...f.chapter.target, relativePath: "moved.tex" };
      vi.spyOn(f.chapter, "target", "get").mockReturnValue(target);
      return both(at, patch(ROOT, "End.", "Last."));
    },
  ],
  [
    "one session holds unfinished input",
    (f, at) => {
      expect(
        f.chapter.retainPendingInput({} as Parameters<typeof f.chapter.retainPendingInput>[0]),
      ).toBe(true);
      return both(at, patch(ROOT, "End.", "Last."));
    },
  ],
  [
    "one session was released",
    (f, at) => {
      f.chapter.release();
      return both(at, patch(ROOT, "End.", "Last."));
    },
  ],
  [
    "the result would read a file named at run time",
    (_, at) => both(at, patch(ROOT, "End.", "\\input{\\next}")),
  ],
  [
    "the result would drop a file it writes",
    (_, at) => both(at, patch(ROOT, "\\input{chapter}", "%\\input{chapter}")),
  ],
  [
    "the paper does not show the insertion",
    (_, at) => ({ ...rootOnly(at), acceptsProjection: () => false }),
  ],
  [
    "the request names another reading",
    (_, at) => ({ ...rootOnly(at), snapshot: { ...at.editorSnapshot, id: "earlier" } }),
  ],
])("writes nothing, in any file, when %s", (_, prepare) => {
  using f = multiOwnerFixture(ROOT);
  const at = reading(f);
  const request = prepare(f, at);
  const before = drafts(f);
  const observer = vi.fn();
  f.root.subscribe(observer);
  f.chapter.subscribe(observer);
  expect(commitProjectEdit(at, request, f.sessions).accepted).toBe(false);
  expect(drafts(f)).toEqual(before);
  expect(observer).not.toHaveBeenCalled();
});

it("refuses a selection that ends the document before an include it keeps", () => {
  using f = multiOwnerFixture(ROOT.replace("End.", "\\input{empty}\r\n\r\nEnd."));
  const files = new Map([
    ...f.read().files,
    ["empty.tex", { contents: "", revision: "e", truncated: false }],
  ]);
  const project = fresh(files);
  const { source } = project.document;
  const editorSnapshot = createLatexEditorSourceSnapshot(
    source,
    files.get("main.tex")!.contents,
    project.context.setupSource,
  );
  const at: ProjectReading = { root: "main.tex", project, files, editorSnapshot };
  const from = source.indexOf("Body.") + 2;
  const to = source.indexOf("End.") + 1;
  const select = (replacement: string) =>
    commitProjectEdit(
      at,
      {
        snapshot: editorSnapshot,
        edit: {
          source,
          projectSelection: true,
          patches: [{ start: from, end: to, expected: source.slice(from, to), replacement }],
        },
      },
      { ...f.sessions, assemble: fresh },
    );
  const before = drafts(f);
  expect(select("\\end{document}")).toMatchObject({
    accepted: false,
    reason: expect.stringContaining("unavailable for undo"),
  });
  expect(drafts(f)).toEqual(before);
  expect(select("").accepted).toBe(true);
});

it("reports an intervening change even in a file outside the batch", () => {
  using f = multiOwnerFixture(ROOT);
  const at = reading(f);
  const stop = f.root.subscribe(() => {
    if (!f.root.getSnapshot().editVersion) return;
    stop();
    f.chapter.change("Listener.", 0);
  });
  const result = commitProjectEdit(at, rootOnly(at), f.sessions);
  if (!result.accepted) throw new Error(result.reason);
  expect(result.reading.files).toEqual(f.read().files);
  expect(result.reading.project).toEqual(fresh(result.reading.files));
  expect(result.inverseEdit).toBeNull();
});

it("keeps the receipt of a write whose session closes during it", () => {
  using f = multiOwnerFixture(ROOT);
  const at = reading(f);
  const sessions: ProjectSessions = {
    ...f.sessions,
    lease: (path) => (f.root.getSnapshot().editVersion === 0 ? f.sessions.lease(path) : null),
  };
  const result = commitProjectEdit(at, rootOnly(at), sessions);
  if (!result.accepted) throw new Error(result.reason);
  expect(result.reading.files).toEqual(f.read().files);
  if (!result.inverseEdit) throw new Error("Missing inverse");
  // The next edit finds the session closed.
  expect(
    commitProjectEdit(
      result.reading,
      { snapshot: result.reading.editorSnapshot, edit: result.inverseEdit },
      sessions,
    ).accepted,
  ).toBe(false);
});
