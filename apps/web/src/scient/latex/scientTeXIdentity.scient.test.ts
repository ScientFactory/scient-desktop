import { it, expect } from "vite-plus/test";
import { LiveIndex, liveOrigin, partsOf } from "./scientTeXLive";
import { projectLatexVisualDocument as parse } from "./latexVisualDocument";
import { assembleLatexProject } from "./latexProjectContext";
import {
  createLatexEditorSourceSnapshot as snapshot,
  invertLatexSourcePatches,
  type LatexSourceEdit,
} from "./latexSourceEditPlan";

const formula = "$\\frac{1}{2}$";
const twin = "Twin " + formula + " here.";
function project(source: string, piece?: string, owner = "a") {
  const files = new Map([
    [
      "main.tex",
      {
        contents: source,
        revision: "v1",
        truncated: false,
        owner: { documentId: owner, editVersion: 1 },
      },
    ],
  ]);
  if (piece)
    files.set("piece.tex", {
      contents: piece,
      revision: "v2",
      truncated: false,
      owner: { documentId: "b", editVersion: 1 },
    });
  const { document, context } = assembleLatexProject("main.tex", files, {
    absent: { has: (path) => !files.has(path) },
  });
  return {
    files,
    document,
    editorSnapshot: snapshot(document.source, source, context.setupSource),
  };
}
function patch(source: string, start: number, end: number, replacement: string) {
  return { source, patches: [{ start, end, expected: source.slice(start, end), replacement }] };
}
function ids(live: LiveIndex, role: string) {
  return live.entries.flatMap((e) =>
    e.objects.filter((o) => o.part.role === role).map((o) => o.id),
  );
}
function run(source: string) {
  const live = new LiveIndex();
  let current = project(source);
  live.install(parse(source), current);
  function change(edit: LatexSourceEdit, history = false) {
    const [p] = edit.patches;
    expect(edit.source).toBe(current.document.source);
    const next = project(
      edit.source.slice(0, p!.start) + p!.replacement + edit.source.slice(p!.end),
    );
    const fresh = parse(next.document.source);
    live.accepted(
      live.revision,
      next.editorSnapshot.id,
      history
        ? {
            source: edit.source,
            patches: [],
            physical: [{ ...edit, path: "main.tex", documentId: "a" }],
          }
        : edit,
    );
    const delta = live.install(structuredClone(fresh), next)!;
    expect(live.entries.map((e) => e.parts)).toEqual(fresh.blocks.map(partsOf));
    const all = live.entries.flatMap((e) => [e.id, ...e.objects.map((o) => o.id)]);
    expect(new Set(all).size).toBe(all.length);
    current = next;
    return {
      delta,
      inverse: {
        source: next.document.source,
        patches: invertLatexSourcePatches(edit.source, edit.patches),
      },
    };
  }
  return {
    live,
    change,
    get current() {
      return current;
    },
  };
}
it("inserts before identical siblings and retains both copies through native undo and redo", () => {
  const src = "Lead.\r\n\r\n" + twin + "\n\n" + twin + "\n\nEnd.";
  const s = run(src),
    { live } = s;
  const blocks = live.entries.map((e) => e.id);
  const den = ids(live, "denominator");
  const at = src.indexOf(twin);
  const edit = patch(src, at, at, twin + "\n\n");
  const inserted = s.change(edit);
  expect(inserted.delta.reused).toBe(4);
  expect(live.entries.slice(2).map((e) => e.id)).toEqual(blocks.slice(1));
  expect(ids(live, "denominator").slice(1)).toEqual(den);
  expect(den).not.toContain(ids(live, "denominator")[0]);
  const undone = s.change(inserted.inverse, true);
  expect(s.current.files.get("main.tex")!.contents).toBe(src);
  expect(live.entries.map((e) => e.id)).toEqual(blocks);
  expect(ids(live, "denominator")).toEqual(den);
  s.change(undone.inverse, true);
  expect(ids(live, "denominator").slice(1)).toEqual(den);
});
it("moves nested IDs across an inline insertion, split and join, with no ordinal fallback", () => {
  const src = "Left " + formula + " right " + formula + " end.";
  const s = run(src),
    { live } = s;
  const roles = ["inline", "fraction", "numerator", "denominator"];
  const before = roles.map((r) => ids(live, r));
  const at = src.indexOf(formula);
  const add = s.change(patch(src, at, at, formula + " "));
  for (const [i, r] of roles.entries()) expect(ids(live, r).slice(1)).toEqual(before[i]);
  s.change(add.inverse, true);
  const split = src.indexOf(" right");
  const result = s.change(patch(src, split, split + 1, "\n\n"));
  expect(live.entries).toHaveLength(2);
  expect(roles.map((r) => ids(live, r))).toEqual(before);
  s.change(result.inverse, true);
  expect(live.entries).toHaveLength(1);
  expect(roles.map((r) => ids(live, r))).toEqual(before);
  expect(s.current.document.source).toBe(src);
});
it("keeps text, display fields and the selected denominator across growth, undo and redo", () => {
  const src = "First.\n\n\\[\\frac{1}{2}+\\frac{1}{2}\\]";
  const s = run(src),
    { live } = s;
  const issued = live.entries.flatMap((e) => e.objects.map((o) => o.id));
  expect(ids(live, "text")).toHaveLength(1);
  expect(ids(live, "display")).toHaveLength(1);
  s.change(patch(src, 3, 3, "abc"));
  const changed = s.current.document.source;
  const start = changed.lastIndexOf("2}") + 1;
  const edit = patch(changed, start, start, "7");
  const hit = live.target(s.current, edit)!;
  expect(hit.origin.id).toBe(ids(live, "denominator")[1]);
  const { delta, inverse } = s.change(edit);
  expect(delta.updated).toContain(hit.origin.id);
  expect(s.current.files.get("main.tex")!.contents).toBe(
    changed.slice(0, start) + "7" + changed.slice(start),
  );
  const undo = s.change(inverse, true);
  s.change(undo.inverse, true);
  expect(live.entries.flatMap((e) => e.objects.map((o) => o.id))).toEqual(issued);
});
it("distinguishes repeated includes with their own bindings and rejects stale evidence", () => {
  const src =
    "\\documentclass{article}\n\\newcommand{\\animal}{first}\n\\begin{document}\nLead.\n\n\\input{piece}\n\n\\renewcommand{\\animal}{next}\n\n\\input{piece}\n\\end{document}";
  const p = project(src, twin),
    live = new LiveIndex();
  live.install(parse(p.document.source, 0, p.editorSnapshot.setupSource), p);
  const uses = live.entries.filter((e) => e.objects.some((o) => o.part.role === "denominator"));
  expect(uses).toHaveLength(2);
  const origins = uses.map((e) =>
    liveOrigin(
      p,
      p.editorSnapshot,
      e.block,
      e.parts.find((x) => x.role === "denominator")!,
    )!,
  );
  expect(origins[0]!.physical.occurrence).not.toBe(origins[1]!.physical.occurrence);
  expect(origins[0]!.physical.from).toBe(origins[1]!.physical.from);
  const prior = ids(live, "denominator");
  expect(new Set(prior).size).toBe(2);
  for (const [i, o] of origins.entries()) {
    const binding = live.definitionAt(p, live.revision, o.assembled.from, "animal");
    expect(binding?.meaning).toMatchObject({
      kind: "defined",
      definition: { body: i ? "next" : "first" },
    });
    expect(binding?.objectId).toBe(prior[i]);
    expect(binding?.blockId).toBe(uses[i]!.id);
  }
  const next = project(src.replace("Lead", "Leads"), twin);
  const at = p.document.source.indexOf("Lead") + 4;
  const edit = patch(p.document.source, at, at, "s");
  live.accepted(live.revision, next.editorSnapshot.id, edit);
  const doc = parse(next.document.source, 0, next.editorSnapshot.setupSource);
  expect(live.install(doc, next, "stale")).toBeNull();
  live.install(doc, next);
  expect(ids(live, "denominator")).toEqual(prior);
  expect(live.target(p, edit)).toBeNull();
  expect(p.files.get("piece.tex")!.contents).toBe(twin);
});
it("tracks a history inverse with a trailing physical newline outside the assembled source", () => {
  const file =
    "\\documentclass{article}\n\\begin{document}\n" + twin + "\n\n" + twin + "\n\\end{document}\n";
  const p = project(file);
  expect(p.document.source).toBe(file.slice(0, -1));
  const live = new LiveIndex();
  live.install(parse(p.document.source), p);
  const initial = ids(live, "denominator");
  const at = file.lastIndexOf("2}") + 1;
  const edited = file.slice(0, at) + "7" + file.slice(at);
  const next = project(edited);
  live.accepted(live.revision, next.editorSnapshot.id, patch(p.document.source, at, at, "7"));
  live.install(parse(next.document.source), next);
  const restored = project(file);
  live.accepted(live.revision, restored.editorSnapshot.id, {
    source: next.document.source,
    patches: [],
    physical: [{ path: "main.tex", documentId: "a", ...patch(edited, at, at + 1, "") }],
  });
  live.install(parse(restored.document.source), restored);
  expect(ids(live, "denominator")).toEqual(initial);
  expect(restored.files.get("main.tex")!.contents).toBe(file);
});
it("rebinds a save echo only for the same session version and bytes", () => {
  const { current, live } = run(twin);
  const start = twin.indexOf("2}") + 1;
  const edit = patch(twin, start, start, "7");
  const prior = live.target(current, edit)!;
  const file = current.files.get("main.tex")!;
  const saved = { ...file, revision: "saved" };
  const query = (f: typeof file) =>
    live.target({ ...current, files: new Map([["main.tex", f]]) }, edit);
  expect(query(saved)?.origin.id).toBe(prior.origin.id);
  expect(query(saved)?.origin.physical.revision).toBe("saved");
  expect(query({ ...saved, owner: { documentId: "a", editVersion: 2 } })).toBeNull();
  expect(query({ ...saved, contents: twin + "x" })).toBeNull();
  expect(query({ ...saved, truncated: true })).toBeNull();
});
it("drops lineage on a missing, false or stale transition or a changed owner", () => {
  for (const mode of ["absent", "wrong", "stale", "owner"]) {
    const src = twin + "\n\n" + twin;
    const { live } = run(src),
      prev = ids(live, "denominator");
    const next = project("X" + src, undefined, mode === "owner" ? "b" : "a");
    if (mode !== "absent")
      live.accepted(
        mode === "stale" ? "old" : live.revision,
        next.editorSnapshot.id,
        patch(src, 0, 0, mode === "wrong" ? "Y" : "X"),
      );
    const delta = live.install(parse(next.document.source), next)!;
    expect(delta.reused).toBe(0);
    expect(ids(live, "denominator").some((id) => prev.includes(id))).toBe(false);
  }
});
it("invalidates a change inside a definition and keeps unvisited parts deferred", () => {
  const src =
    "\\newcommand{\\animal}{cat}\n\n" + Array.from({ length: 220 }, () => twin).join("\n\n");
  const { live } = run(src);
  expect(live.entries.every((e) => e.deferred)).toBe(true);
  const at = src.indexOf("cat");
  const next = project(src.replace("cat", "dog"));
  live.accepted(live.revision, next.editorSnapshot.id, patch(src, at, at + 3, "dog"));
  expect(live.install(parse(next.document.source), next)!.reused).toBe(0);
  expect(live.entries.every((e) => e.deferred)).toBe(true);
});
