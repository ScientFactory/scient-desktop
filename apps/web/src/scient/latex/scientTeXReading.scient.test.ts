import { expect, it, vi } from "vite-plus/test";
import { assembleLatexProject } from "./latexProjectContext";
import { createLatexEditorSourceSnapshot } from "./latexSourceEditPlan";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { compileScientTeXReading, stableCompilerEnabled } from "./scientTeXLive";
import { liveEnabled } from "./scientTeXSchedule";

it("enables Dev readings independently of experimental editing and allows opt-out", () => {
  const flags = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => flags.get(key) ?? null });
  try {
    expect(stableCompilerEnabled()).toBe(true);
    expect(liveEnabled()).toBe(false);
    flags.set("scient.compiler", "off");
    expect(stableCompilerEnabled()).toBe(false);
    expect(liveEnabled()).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

function fixture() {
  const root = "root.tex";
  const child = "part.tex";
  const file = (contents: string, documentId: string) => ({
    contents,
    revision: "v1",
    truncated: false,
    owner: { documentId, editVersion: 2 },
  });
  const source =
    "\\documentclass{article}\r\n\\begin{document}\n\nLead.\n\n" +
    "\\input{part}\n\nMore.\n\n\\input{part}\n\n\\end{document}\n";
  const files = new Map([
    [root, file(source, "a")],
    [child, file("Twin $x$.\r\n", "b")],
  ]);
  const { document, context } = assembleLatexProject(root, files, {
    absent: { has: (path) => !files.has(path) },
  });
  const snapshot = createLatexEditorSourceSnapshot(document.source, source, context.setupSource);
  const project = { document, files, editorSnapshot: snapshot };
  const doc = projectLatexVisualDocument(document.source, 0, snapshot.setupSource);
  const read = compileScientTeXReading(doc, snapshot, root, project)!;
  const from = document.source.indexOf("Twin");
  return { root, child, doc, project, snapshot, read, from };
}

it("links both appearances to one chapter without offering an edit target", () => {
  const { doc, project, read, from } = fixture();
  const last = doc.source.lastIndexOf("Twin");
  expect(last).toBeGreaterThan(from);
  const links = [from, last].map((at) => read.sourceLink(doc, project, at, at + 4)!);
  for (const link of links) {
    expect(link.physical).toMatchObject({ path: "part.tex", from: 0, to: 4, revision: "v1" });
  }
  expect(links[0]!.physical.occurrence).not.toBe(links[1]!.physical.occurrence);
  expect(links[0]!.blockId).not.toBe(links[1]!.blockId);
  expect(read.sourceLink(doc, project, from, last + 4)).toBeNull();
  expect(read).not.toHaveProperty("target");
  expect(read.compilationBase(doc, project.editorSnapshot, project)).toBeUndefined();
});

it("carries exact single-root validation through typing without experimental definitions", () => {
  const root = "a.tex";
  let source = "\\documentclass{article}\r\n\\begin{document}\nLead.\n\nTwin $x$.\n\\end{document}";
  let doc = projectLatexVisualDocument(source);
  for (const [i, text] of ["Leadx.", "Leadxy.", "Leadx.", "Lead."].entries()) {
    const file = {
      contents: source,
      revision: "r1",
      truncated: false,
      owner: { documentId: "a", editVersion: i },
    };
    const files = new Map([[root, file]]);
    const { document, context } = assembleLatexProject(root, files, {
      absent: { has: (path) => !files.has(path) },
    });
    const snapshot = createLatexEditorSourceSnapshot(document.source, source, context.setupSource);
    const project = { document, editorSnapshot: snapshot, files };
    const read = compileScientTeXReading(doc, snapshot, root, project)!;
    const base = read.compilationBase(doc, snapshot, project);
    expect(base).toBe(snapshot.id);
    expect(read.compilationBase(doc, { ...snapshot }, project)).toBeUndefined();
    expect(read.compilationBase({ ...doc }, snapshot, project)).toBeUndefined();
    for (const changed of [
      { ...file, revision: "r2" },
      { ...file, owner: { ...file.owner, editVersion: i + 1 } },
      { ...file, owner: { ...file.owner, documentId: "b" } },
      { ...file, contents: source + "hidden" },
      { ...file, truncated: true },
    ]) {
      expect(
        read.compilationBase(doc, snapshot, {
          ...project,
          files: new Map([[root, changed]]),
        }),
      ).toBeUndefined();
    }
    const content = structuredClone(doc.content);
    content.content![0]!.content![0]!.text = text;
    const marks: unknown[] = [];
    const settings = { rootSource: source, setupSource: source, liveDefinitions: false };
    const ordinary = applyLatexVisualDocumentChange(source, doc, content, settings);
    const change = applyLatexVisualDocumentChange(source, doc, content, {
      ...settings,
      localRoot: !!base,
      stableLocalBase: !!base,
      onCompile: (...detail) => marks.push(...detail),
    })!;
    expect(change.edit).toEqual(ordinary?.edit);
    expect(change.source).toBe(source.replace(/Lead\w*\./u, text));
    expect(marks).toContain(i ? "retained" : "checked");
    expect(marks).toContain("carry");
    doc = change.projection;
    source = change.source;
  }
});

it("rejects stale projections, setup, owner changes and partial reads even at identical text", () => {
  const { root, child, doc, project, snapshot, read, from } = fixture();
  const files = new Map(project.files);
  const lookup = () => read.sourceLink(doc, { ...project, files }, from, from + 4);
  expect(lookup()?.physical.path).toBe(child);
  expect(read.sourceLink({ ...doc }, project, from, from + 4)).toBeNull();
  expect(compileScientTeXReading(doc, { ...snapshot, setupSource: "" }, root, project)).toBeNull();
  expect(compileScientTeXReading(doc, snapshot, child, project)).toBeNull();
  const file = files.get(child)!;
  files.set(child, { ...file, revision: "v2" });
  expect(lookup()).toBeNull();
  const next = compileScientTeXReading(doc, snapshot, root, { ...project, files })!;
  expect(next.sourceLink(doc, { ...project, files }, from, from + 4)?.physical.revision).toBe("v2");
  files.set(child, { ...file, owner: { ...file.owner, documentId: "other" } });
  expect(lookup()).toBeNull();
  files.set(child, { ...file, truncated: true });
  expect(lookup()).toBeNull();
  expect(compileScientTeXReading(doc, snapshot, root, { ...project, files })).toBeNull();
});
