import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { describe, expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import {
  applyLatexVisualDocumentChange,
  latexVisualBlockSourceEdit,
  projectLatexVisualDocument,
} from "./latexVisualDocument";
import {
  assembleVisualProject,
  placeBuildPageAnchors,
  planVisualFileEdit,
  planVisualProjectEdit,
  selectedVisualFileEdit,
  type VisualProjectFile,
} from "./latexProjectVisual";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { invertLatexSourcePatches, latexOwnedSourcePatch } from "./latexSourceEditPlan";
import { assembleLatexProject, latexProjectOwners } from "./latexProjectContext";
import { latexEnvironmentDeclarations } from "./latexEnvironmentDeclarations";

const nativeFile = (contents: string, documentId: string, editVersion = 0): VisualProjectFile => ({
  contents,
  revision: `revision-${documentId}`,
  truncated: false,
  owner: { documentId, editVersion },
});
const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;

function project(root: string, includes: readonly [string, string][]) {
  const files = new Map<string, VisualProjectFile>();
  files.set("main.tex", nativeFile(root, "root-owner"));
  for (const [path, contents] of includes) files.set(path, nativeFile(contents, `owner-${path}`));
  return { files, assembled: assembleVisualProject("main.tex", files) };
}

function replacement(source: string, needle: string, value: string, from = 0) {
  const start = source.indexOf(needle, from);
  if (start < 0) throw new Error("Missing fixture range");
  return { start, end: start + needle.length, expected: needle, replacement: value };
}

describe("owned physical LaTeX edits", () => {
  it("routes only the edited included bytes, preserving wrappers, comments and CRLF", () => {
    const root = document("Root paragraph.\n\n\\input{chapter}");
    const chapter =
      "% untouched 😀 comment\r\n\\section{Chapter}\r\nBefore \\textit{original} after.\r\n";
    const { files, assembled } = project(root, [["chapter.tex", chapter]]);
    const patch = replacement(assembled.source, "original", "edited");
    const plan = planVisualProjectEdit(
      assembled,
      { source: assembled.source, patches: [patch] },
      files,
      "main.tex",
    );
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["chapter.tex"]);
    const edit = plan.edits.get("chapter.tex")!;
    expect(edit).toMatchObject({ documentId: "owner-chapter.tex", basedOnVersion: 0 });
    expect(applyDocumentSourcePatches(chapter, edit.patches)).toBe(
      chapter.replace("original", "edited"),
    );
    expect(files.get("main.tex")!.contents).toBe(root);
  });

  it("rejects a replacement crossing physical include owners without partial patches", () => {
    const root = document("\\input{first}\\input{second}");
    const { files, assembled } = project(root, [
      ["first.tex", "First.\n"],
      ["second.tex", "Second.\n"],
    ]);
    const start = assembled.source.indexOf("First.");
    const end = assembled.source.indexOf("Second.") + "Second.".length;
    const plan = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: [
          { start, end, expected: assembled.source.slice(start, end), replacement: "Merged." },
        ],
      },
      files,
      "main.tex",
    );
    expect(plan.error).not.toBeNull();
    expect([...plan.edits]).toEqual([]);
    expect(files.get("first.tex")!.contents).toBe("First.\n");
    expect(files.get("second.tex")!.contents).toBe("Second.\n");
    expect(files.get("main.tex")!.contents).toBe(root);
  });

  it("does not authorize synthetic include page breaks", () => {
    const root = document("\\include{chapter}");
    const { files, assembled } = project(root, [["chapter.tex", "Chapter.\n"]]);
    const separator = assembled.spans.find(
      (span) =>
        span.path === null && assembled.source.slice(span.from, span.to).includes("\\clearpage"),
    )!;
    const plan = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: [
          {
            start: separator.from,
            end: separator.to,
            expected: assembled.source.slice(separator.from, separator.to),
            replacement: "",
          },
        ],
      },
      files,
      "main.tex",
    );
    expect(plan.error).not.toBeNull();
    expect([...plan.edits]).toEqual([]);
    expect(files.get("main.tex")!.contents).toBe(root);
    expect(files.get("chapter.tex")!.contents).toBe("Chapter.\n");
  });

  it("requires an explicit side for boundary insertions instead of preferring the open file", () => {
    const root = document("\\input{chapter}");
    const { files, assembled } = project(root, [["chapter.tex", "Chapter.\n"]]);
    const offset = assembled.source.indexOf("Chapter.");
    const patches = [{ start: offset, end: offset, expected: "", replacement: "Inserted.\n" }];
    const unowned = planVisualProjectEdit(
      assembled,
      { source: assembled.source, patches },
      files,
      "main.tex",
    );
    expect([...unowned.edits]).toEqual([]);
    expect(unowned.error).not.toBeNull();
    const chapter = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: patches.map((patch) => ({ ...patch, insertionAffinity: "after" as const })),
      },
      files,
      "main.tex",
    );
    expect(chapter.error).toBeNull();
    expect([...chapter.edits.keys()]).toEqual(["chapter.tex"]);
    expect(
      applyDocumentSourcePatches("Chapter.\n", chapter.edits.get("chapter.tex")!.patches),
    ).toBe("Inserted.\nChapter.\n");
    const beforeInclude = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: patches.map((patch) => ({ ...patch, insertionAffinity: "before" as const })),
      },
      files,
      "main.tex",
    );
    expect(beforeInclude.error).toBeNull();
    expect([...beforeInclude.edits.keys()]).toEqual(["main.tex"]);
    expect(applyDocumentSourcePatches(root, beforeInclude.edits.get("main.tex")!.patches)).toBe(
      root.replace("\\input{chapter}", "Inserted.\n\\input{chapter}"),
    );
  });

  it("applies a repeated included range once and updates every assembled appearance", () => {
    const root = document("\\input{chapter}\n\\input{chapter}");
    const { files, assembled } = project(root, [["chapter.tex", "Original.\n"]]);
    const first = replacement(assembled.source, "Original.", "Changed.");
    const second = replacement(assembled.source, "Original.", "Changed.", first.end);
    const plan = planVisualProjectEdit(
      assembled,
      { source: assembled.source, patches: [first, second] },
      files,
      "main.tex",
    );
    expect(plan.error).toBeNull();
    const edit = plan.edits.get("chapter.tex")!;
    expect(edit.patches).toEqual([
      { start: 0, end: 9, expected: "Original.", replacement: "Changed." },
    ]);
    const changed = applyDocumentSourcePatches(files.get("chapter.tex")!.contents, edit.patches);
    files.set("chapter.tex", nativeFile(changed, "owner-chapter.tex", 1));
    expect(assembleVisualProject("main.tex", files).source).toBe(
      assembled.source.replaceAll("Original.", "Changed."),
    );
    expect(files.get("main.tex")!.contents).toBe(root);
  });

  it("refuses different inserts at one offset of two appearances of a chapter", () => {
    // The review's probe: X and Y at offset 1 of separate inclusions both landed at offset 1.
    const { files, assembled } = project(document("\\input{chapter}\n\\input{chapter}"), [
      ["chapter.tex", "Original.\n"],
    ]);
    const first = assembled.source.indexOf("Original.") + 1;
    const second = assembled.source.indexOf("Original.", first) + 1;
    const insert = (start: number, value: string) => ({
      start,
      end: start,
      expected: "",
      replacement: value,
    });
    const plan = planVisualProjectEdit(
      assembled,
      { source: assembled.source, patches: [insert(first, "X"), insert(second, "Y")] },
      files,
      "main.tex",
    );
    expect(plan.error).not.toBeNull();
    expect([...plan.edits]).toEqual([]);
    expect(files.get("chapter.tex")!.contents).toBe("Original.\n");
    // The same insert in both appearances is one edit of the file.
    const same = planVisualProjectEdit(
      assembled,
      { source: assembled.source, patches: [insert(first, "X"), insert(second, "X")] },
      files,
      "main.tex",
    );
    expect(same.error).toBeNull();
    expect(applyDocumentSourcePatches("Original.\n", same.edits.get("chapter.tex")!.patches)).toBe(
      "OXriginal.\n",
    );
  });

  it("refuses an edit that would change a locked piece in another appearance", () => {
    // The review's probe: the second appearance reads \zoo{Keep} as one locked piece.
    const root = document(String.raw`\input{d}

\input{ch}

\renewcommand{\zoo}[1]{#1}

\input{ch}`);
    const { files, assembled } = project(root, [
      ["d.tex", String.raw`\newcommand{\zoo}{Z}`],
      ["ch.tex", String.raw`A \zoo{Keep} B.`],
    ]);
    const projection = projectLatexVisualDocument(assembled.source);
    const next = JSON.parse(
      JSON.stringify(projection.content).replace('"text":"Keep B."', '"text":"Lose B."'),
    ) as JSONContent;
    const change = applyLatexVisualDocumentChange(assembled.source, projection, next);
    expect(change?.edit.patches).toHaveLength(1);
    const plan = planVisualProjectEdit(assembled, change!.edit, files, "main.tex");
    expect(plan.error).not.toBeNull();
    expect([...plan.edits]).toEqual([]);
    // Text outside the piece in both appearances is still one edit of the file.
    const text = applyLatexVisualDocumentChange(
      assembled.source,
      projection,
      JSON.parse(
        JSON.stringify(projection.content).replace('"text":"A "', '"text":"An "'),
      ) as JSONContent,
    );
    const plain = planVisualProjectEdit(assembled, text!.edit, files, "main.tex");
    expect(plain.error).toBeNull();
    expect(
      applyDocumentSourcePatches(files.get("ch.tex")!.contents, plain.edits.get("ch.tex")!.patches),
    ).toBe(String.raw`An \zoo{Keep} B.`);
  });

  it("refuses an edit whose run of equal letters spans the parent and a shared child", () => {
    // The review's probe: `aa` of the root and `aa.` of a.tex read `aaaa.`; deleting the first
    // letter must not take a letter from a.tex, which the second paragraph also shows.
    const root =
      "\\documentclass{article}\n\\begin{document}\naa\\input{a}\n\n\\input{a}\n\\end{document}";
    const { files, assembled } = project(root, [["a.tex", "aa."]]);
    const projection = projectLatexVisualDocument(assembled.source);
    const edit = (from: string, to: string) => {
      const next = JSON.parse(
        JSON.stringify(projection.content).replace(`"text":"${from}"`, `"text":"${to}"`),
      ) as JSONContent;
      const change = applyLatexVisualDocumentChange(assembled.source, projection, next);
      return planVisualProjectEdit(assembled, change!.edit, files, "main.tex");
    };
    const shared = edit("aaaa.", "aaa.");
    expect(shared.error).not.toBeNull();
    expect([...shared.edits]).toEqual([]);
    // Inside one file the run is that file's own: the edit goes through.
    const own = edit("aa.", "a.");
    expect(own.error).toBeNull();
    expect(applyDocumentSourcePatches("aa.", own.edits.get("a.tex")!.patches)).toBe("a.");
    // A letter that is not part of a run stays editable next to the boundary.
    const plain = edit("aaaa.", "aaaa!");
    expect(plain.error).toBeNull();
    expect(applyDocumentSourcePatches("aa.", plain.edits.get("a.tex")!.patches)).toBe("aa!");
  });

  it("refuses a run of equal letters too long to see where it ends", () => {
    // The review's probe: 4,097 letters in the shared chapter, one more in the parent.
    const run = "a".repeat(4097);
    const { files, assembled } = project(document("a\\input{a}\n\n\\input{a}"), [
      ["a.tex", `${run}.`],
    ]);
    const projection = projectLatexVisualDocument(assembled.source);
    const next = JSON.parse(
      JSON.stringify(projection.content).replace(`"text":"a${run}."`, `"text":"${run}."`),
    ) as JSONContent;
    const change = applyLatexVisualDocumentChange(assembled.source, projection, next);
    const plan = planVisualProjectEdit(assembled, change!.edit, files, "main.tex");
    expect(plan.error).not.toBeNull();
    expect([...plan.edits]).toEqual([]);
    // A short run inside one file stays editable.
    const short = project(document("\\input{b}"), [["b.tex", "bbb."]]);
    const shortProjection = projectLatexVisualDocument(short.assembled.source);
    const shortNext = JSON.parse(
      JSON.stringify(shortProjection.content).replace(`"text":"bbb."`, `"text":"bb."`),
    ) as JSONContent;
    const shortChange = applyLatexVisualDocumentChange(
      short.assembled.source,
      shortProjection,
      shortNext,
    );
    expect(
      planVisualProjectEdit(short.assembled, shortChange!.edit, short.files, "main.tex").error,
    ).toBeNull();
  });

  it("still adds a paragraph at a chapter's end where only line breaks repeat", () => {
    const root = document("\\input{chapter}\n\nAfter.");
    const { files, assembled } = project(root, [["chapter.tex", "Chap.\n"]]);
    const start = assembled.source.indexOf("Chap.") + "Chap.".length;
    const plan = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: [
          { start, end: start, expected: "", replacement: "\n\nNew.", insertionAffinity: "before" },
        ],
      },
      files,
      "main.tex",
    );
    expect(plan.error).toBeNull();
    expect(applyDocumentSourcePatches("Chap.\n", plan.edits.get("chapter.tex")!.patches)).toBe(
      "Chap.\n\nNew.\n",
    );
  });

  it("refuses contradictory edits to two appearances of the same native range", () => {
    const { files, assembled } = project(document("\\input{chapter}\\input{chapter}"), [
      ["chapter.tex", "Original.\n"],
    ]);
    const first = replacement(assembled.source, "Original.", "First.");
    const second = replacement(assembled.source, "Original.", "Second.", first.end);
    const plan = planVisualProjectEdit(
      assembled,
      { source: assembled.source, patches: [first, second] },
      files,
      "main.tex",
    );
    expect(plan.error).not.toBeNull();
    expect([...plan.edits]).toEqual([]);
    expect(files.get("chapter.tex")!.contents).toBe("Original.\n");
  });

  it("allows multiple body and root patches in one physical file but refuses two-file requirements", () => {
    const root = document("Original.");
    const { files, assembled } = project(root, []);
    const packageAt = root.indexOf("\\begin{document}");
    const rootPatch = {
      start: packageAt,
      end: packageAt,
      expected: "",
      replacement: "\\usepackage{xcolor}\n",
    };
    const bodyPatch = replacement(assembled.source, "Original.", "Changed.");
    const plan = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: [bodyPatch],
        root: { source: root, patches: [rootPatch] },
      },
      files,
      "main.tex",
    );
    expect(plan.error).toBeNull();
    const edit = plan.edits.get("main.tex")!;
    const next = applyDocumentSourcePatches(root, edit.patches);
    expect(next).toBe(
      root
        .replace("\\begin{document}", "\\usepackage{xcolor}\n\\begin{document}")
        .replace("Original.", "Changed."),
    );
    expect(applyDocumentSourcePatches(next, invertLatexSourcePatches(root, edit.patches))).toBe(
      root,
    );

    const includedRoot = document("\\input{chapter}");
    const included = project(includedRoot, [["chapter.tex", "Original.\n"]]);
    const includedAt = includedRoot.indexOf("\\begin{document}");
    const refused = planVisualProjectEdit(
      included.assembled,
      {
        source: included.assembled.source,
        patches: [replacement(included.assembled.source, "Original.", "Changed.")],
        root: {
          source: includedRoot,
          patches: [{ ...rootPatch, start: includedAt, end: includedAt }],
        },
      },
      included.files,
      "main.tex",
    );
    expect(refused.error).not.toBeNull();
    expect([...refused.edits]).toEqual([]);
    expect(included.files.get("main.tex")!.contents).toBe(includedRoot);
    expect(included.files.get("chapter.tex")!.contents).toBe("Original.\n");
  });

  it("binds history to a stable document owner through a rename, not a stale path", () => {
    const root = document("Changed.");
    const files = new Map<string, VisualProjectFile>();
    files.set("renamed.tex", nativeFile(root, "stable-document", 8));
    const assembled = assembleVisualProject("renamed.tex", files);
    const plan = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: [],
        physical: [
          {
            path: "old.tex",
            documentId: "stable-document",
            source: root,
            patches: [replacement(root, "Changed.", "Original.")],
          },
        ],
      },
      files,
      "renamed.tex",
    );
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["renamed.tex"]);
    const edit = plan.edits.get("renamed.tex")!;
    expect(edit.basedOnVersion).toBe(8);
    expect(applyDocumentSourcePatches(root, edit.patches)).toBe(document("Original."));
    const stale = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: [],
        physical: [
          {
            path: "renamed.tex",
            documentId: "previous-owner",
            source: root,
            patches: edit.patches,
          },
        ],
      },
      files,
      "renamed.tex",
    );
    expect(stale.error).not.toBeNull();
    expect([...stale.edits]).toEqual([]);
    expect(files.get("renamed.tex")!.contents).toBe(root);
  });

  it.each(["surrogate", "crlf"])("rejects a %s split without a physical plan", (kind) => {
    const source = document("Emoji 😀.\r\nNext.");
    const { files, assembled } = project(source, []);
    const start = kind === "surrogate" ? source.indexOf("😀") + 1 : source.indexOf("\r\n") + 1;
    const plan = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: [{ start, end: start, expected: "", replacement: "broken" }],
      },
      files,
      "main.tex",
    );
    expect(plan.error).not.toBeNull();
    expect([...plan.edits]).toEqual([]);
    expect(files.get("main.tex")!.contents).toBe(source);
  });

  it("ignores literal/comment includes without shifting astral source offsets", () => {
    const root = document(
      "\\begin{comment}\n😀 \\input{absent}\n\\end{comment}\n\\verb|😀 \\input{absent}|\n\\input{chapter}",
    );
    const { files, assembled } = project(root, [["chapter.tex", "Original.\n"]]);
    expect(assembled.errors).toEqual([]);
    expect(assembled.missing).toEqual([]);
    expect(assembled.source).toBe(root.replace("\\input{chapter}", "Original.\n"));
    const plan = planVisualProjectEdit(
      assembled,
      {
        source: assembled.source,
        patches: [replacement(assembled.source, "Original.", "Changed.")],
      },
      files,
      "main.tex",
    );
    expect(plan.error).toBeNull();
    expect(applyDocumentSourcePatches("Original.\n", plan.edits.get("chapter.tex")!.patches)).toBe(
      "Changed.\n",
    );
  });
});

describe("owned source inverse boundaries", () => {
  it("minimizes Unicode and line-ending replacements without splitting source units", () => {
    const source = "Before 😀\r\nAfter.";
    const patch = latexOwnedSourcePatch(source, 0, source.length, "Before 😁\nAfter.")!;
    expect(applyDocumentSourcePatches(source, [patch])).toBe("Before 😁\nAfter.");
    expect(
      applyDocumentSourcePatches("Before 😁\nAfter.", invertLatexSourcePatches(source, [patch])),
    ).toBe(source);
  });

  it("inverts same-offset insertions and a replacement in their native application order", () => {
    const source = "Alpha.";
    const patches = [
      { start: 0, end: 0, expected: "", replacement: "First " },
      { start: 0, end: 0, expected: "", replacement: "Second " },
      { start: 0, end: 5, expected: "Alpha", replacement: "Beta" },
    ];
    const next = applyDocumentSourcePatches(source, patches);
    expect(next).toBe("First Second Beta.");
    expect(applyDocumentSourcePatches(next, invertLatexSourcePatches(source, patches))).toBe(
      source,
    );
  });
});

function prependOwnedText(node: JSONContent, needle: string, prefix: string): boolean {
  if (node.type === "text" && node.text === needle) {
    node.text = prefix + node.text;
    return true;
  }
  let changed = false;
  for (const child of node.content ?? [])
    if (prependOwnedText(child, needle, prefix)) changed = true;
  return changed;
}

function appendOwnedText(node: JSONContent, needle: string, suffix: string): boolean {
  if (node.type === "text" && node.text === needle) {
    node.text += suffix;
    return true;
  }
  let changed = false;
  for (const child of node.content ?? [])
    if (appendOwnedText(child, needle, suffix)) changed = true;
  return changed;
}

describe("adapter insertion provenance through physical includes", () => {
  it("appends prose at included EOF without a newline and preserves its exact native inverse", () => {
    const root = document("Root.\n\n\\input{chapter}");
    const { files, assembled } = project(root, [["chapter.tex", "Ending."]]);
    const projection = projectLatexVisualDocument(assembled.source);
    const content = structuredClone(projection.content);
    if (!appendOwnedText(content, "Ending.", " More.")) throw new Error("Missing fixture prose");
    const change = applyLatexVisualDocumentChange(assembled.source, projection, content);
    if (!change) throw new Error("Owned prose append was refused");
    const plan = planVisualProjectEdit(assembled, change.edit, files, "main.tex");
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["chapter.tex"]);
    const edit = plan.edits.get("chapter.tex")!;
    const next = applyDocumentSourcePatches("Ending.", edit.patches);
    expect(next).toBe("Ending. More.");
    expect(
      applyDocumentSourcePatches(next, invertLatexSourcePatches("Ending.", edit.patches)),
    ).toBe("Ending.");
    expect(files.get("main.tex")!.contents).toBe(root);
  });

  it("keeps root prose ownership when the paragraph retains a following included comment", () => {
    const root = document("Alpha.\\input{chapter}");
    const chapter = "% untouched included comment\n\nBeta.";
    const { files, assembled } = project(root, [["chapter.tex", chapter]]);
    const projection = projectLatexVisualDocument(assembled.source);
    const content = structuredClone(projection.content);
    if (!appendOwnedText(content, "Alpha.", " More.")) throw new Error("Missing fixture prose");
    const change = applyLatexVisualDocumentChange(assembled.source, projection, content);
    if (!change) throw new Error("Owned root append was refused");
    const plan = planVisualProjectEdit(assembled, change.edit, files, "main.tex");
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["main.tex"]);
    expect(applyDocumentSourcePatches(root, plan.edits.get("main.tex")!.patches)).toBe(
      root.replace("Alpha.", "Alpha. More."),
    );
    expect(files.get("chapter.tex")!.contents).toBe(chapter);
  });

  it("owns every EOF insertion in a multi-block edit of repeated input", () => {
    const root = document("\\input{chapter}\n\\input{chapter}");
    const { files, assembled } = project(root, [["chapter.tex", "Ending."]]);
    const projection = projectLatexVisualDocument(assembled.source);
    const content = structuredClone(projection.content);
    if (!appendOwnedText(content, "Ending.", "!"))
      throw new Error("Missing repeated fixture prose");
    const change = applyLatexVisualDocumentChange(assembled.source, projection, content);
    if (!change) throw new Error("Owned repeated append was refused");
    const plan = planVisualProjectEdit(assembled, change.edit, files, "main.tex");
    expect(plan.error).toBeNull();
    const edit = plan.edits.get("chapter.tex")!;
    expect(applyDocumentSourcePatches("Ending.", edit.patches)).toBe("Ending.!");
    files.set("chapter.tex", nativeFile("Ending.!", "owner-chapter.tex", 1));
    expect(assembleVisualProject("main.tex", files).source).toBe(
      assembled.source.replaceAll("Ending.", "Ending.!"),
    );
  });

  it("owns a raw-block suffix at included EOF rather than its old block-start hint", () => {
    const root = document("Root.\n\n\\input{chapter}");
    const original = "\\unknown{value}";
    const { files, assembled } = project(root, [["chapter.tex", original]]);
    const projection = projectLatexVisualDocument(assembled.source);
    const block = projection.blocks.find((item) => item.node.type === "latexRawBlock")!;
    const edit = latexVisualBlockSourceEdit(assembled.source, block, original + "% suffix");
    if (!edit) throw new Error("Owned raw append was refused");
    const plan = planVisualProjectEdit(assembled, edit, files, "main.tex");
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["chapter.tex"]);
    expect(applyDocumentSourcePatches(original, plan.edits.get("chapter.tex")!.patches)).toBe(
      original + "% suffix",
    );
    expect(files.get("main.tex")!.contents).toBe(root);
  });
});

describe("empty and leading physical source boundaries", () => {
  // The open chapter's own session plans the project's physical patches a second time.
  it.for([
    ["Ending.", "append", "Ending. More."],
    ["Ending.\n", "append", "Ending. More.\n"],
    ["Ending.\r\n", "append", "Ending. More.\r\n"],
    ["Ending.", "prepend", "New Ending."],
    ["Ending.\n", "prepend", "New Ending.\n"],
    ["Ending.\r\n", "prepend", "New Ending.\r\n"],
  ] as const)(
    "lets the open chapter's session take an edit at its very edge: %j %s",
    ([chapter, side, expected]) => {
      const root = document("Root.\n\n\\input{chapter}");
      const { files, assembled } = project(root, [["chapter.tex", chapter]]);
      const projection = projectLatexVisualDocument(assembled.source);
      const content = structuredClone(projection.content);
      const changed =
        side === "append"
          ? appendOwnedText(content, "Ending.", " More.")
          : prependOwnedText(content, "Ending.", "New ");
      if (!changed) throw new Error("Missing fixture prose");
      const change = applyLatexVisualDocumentChange(assembled.source, projection, content);
      if (!change) throw new Error("Owned edge edit was refused");
      const plan = planVisualProjectEdit(assembled, change.edit, files, "main.tex");
      expect(plan.error).toBeNull();
      const physical = plan.edits.get("chapter.tex")!;
      const [patch] = physical.patches;
      expect(patch!.start === patch!.end).toBe(true);
      // Without a trailing line break the append is at the file's physical end.
      expect(patch!.start).toBe(side === "prepend" ? 0 : "Ending.".length);

      const file = files.get("chapter.tex")!;
      const selected = planVisualFileEdit(
        "chapter.tex",
        file,
        selectedVisualFileEdit("chapter.tex", chapter, physical),
      );
      expect(selected.error).toBeNull();
      const edit = selected.edits.get("chapter.tex")!;
      expect(edit.basedOnVersion).toBe(file.owner!.editVersion);
      const next = applyDocumentSourcePatches(chapter, edit.patches);
      expect(next).toBe(expected);
      expect(
        applyDocumentSourcePatches(next, invertLatexSourcePatches(chapter, edit.patches)),
      ).toBe(chapter);

      // The owner and its bytes are still checked: another owner or changed text is refused.
      const elsewhere = { ...file, owner: { documentId: "another-owner", editVersion: 0 } };
      expect(
        planVisualFileEdit(
          "chapter.tex",
          elsewhere,
          selectedVisualFileEdit("chapter.tex", chapter, physical),
        ).error,
      ).not.toBeNull();
      expect(
        planVisualFileEdit(
          "chapter.tex",
          { ...file, contents: chapter + "%" },
          selectedVisualFileEdit("chapter.tex", chapter, physical),
        ).error,
      ).not.toBeNull();
    },
  );

  it("prepends into an input-only root without inventing an empty parent owner", () => {
    const root = "\\input{chapter}";
    const { files, assembled } = project(root, [["chapter.tex", "Ending."]]);
    const projection = projectLatexVisualDocument(assembled.source);
    const content = structuredClone(projection.content);
    const paragraph = content.content?.find((node) => node.type === "paragraph");
    if (!paragraph) throw new Error("The native prose has no authoring paragraph");
    paragraph.content![0]!.text = "New Ending.";
    const change = applyLatexVisualDocumentChange(assembled.source, projection, content);
    if (!change) throw new Error("Owned prefix edit was refused");
    const plan = planVisualProjectEdit(assembled, change.edit, files, "main.tex");
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["chapter.tex"]);
    expect(applyDocumentSourcePatches("Ending.", plan.edits.get("chapter.tex")!.patches)).toBe(
      "New Ending.",
    );
    expect(files.get("main.tex")!.contents).toBe(root);
  });

  it.each(["", "\\endinput\nIgnored native suffix."])(
    "starts an empty visible native source and preserves ignored suffix bytes: %j",
    (source) => {
      const { files, assembled } = project(source, []);
      const projection = projectLatexVisualDocument(assembled.source);
      const content = structuredClone(projection.content);
      const paragraph = content.content?.find((node) => node.type === "paragraph");
      if (!paragraph) throw new Error("The empty native source has no authoring paragraph");
      paragraph.content = [{ type: "text", text: "New native prose." }];
      const change = applyLatexVisualDocumentChange(assembled.source, projection, content);
      if (!change) throw new Error("Initial native typing was refused");
      const plan = planVisualProjectEdit(assembled, change.edit, files, "main.tex");
      expect(plan.error).toBeNull();
      expect([...plan.edits.keys()]).toEqual(["main.tex"]);
      const patches = plan.edits.get("main.tex")!.patches;
      const native = applyDocumentSourcePatches(source, patches);
      expect(native).toBe("New native prose." + source);
      expect(applyDocumentSourcePatches(native, invertLatexSourcePatches(source, patches))).toBe(
        source,
      );
    },
  );

  it("restores a deleted whole native file through its known empty boundary", () => {
    const original = "Native 😀.\r\n";
    const erase = { start: 0, end: original.length, expected: original, replacement: "" };
    const { files, assembled } = project("", []);
    const plan = planVisualProjectEdit(
      assembled,
      { source: "", patches: invertLatexSourcePatches(original, [erase]) },
      files,
      "main.tex",
    );
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["main.tex"]);
    expect(applyDocumentSourcePatches("", plan.edits.get("main.tex")!.patches)).toBe(original);
  });
});

describe("generator composition preserves surrounding physical ownership", () => {
  const loop = "\\n=0\\loop\\advance\\n by 1 Paragraph \\the\\n.\\par\\ifnum\\n<2\\repeat";
  const root = (body: string) =>
    `\\documentclass{article}\n\\newcount\\n\n\\begin{document}\n${body}\n\\end{document}`;

  it("materializes the owning loop without discarding another owned insertion at included EOF", () => {
    const parent = root("\\input{chapter}");
    const original = loop + "\n\nAfter.";
    const { files, assembled } = project(parent, [["chapter.tex", original]]);
    const projection = projectLatexVisualDocument(assembled.source);
    const content = structuredClone(projection.content);
    appendOwnedText(content, "Paragraph 1.", " Edited.");
    appendOwnedText(content, "After.", " More.");
    const change = applyLatexVisualDocumentChange(assembled.source, projection, content);
    if (!change) throw new Error("Generator and EOF edit were refused");
    const plan = planVisualProjectEdit(assembled, change.edit, files, "main.tex");
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["chapter.tex"]);
    const patches = plan.edits.get("chapter.tex")!.patches;
    const native = applyDocumentSourcePatches(original, patches);
    expect(native).toBe("Paragraph 1. Edited.\\par\nParagraph 2.\\par\n\nAfter. More.");
    expect(applyDocumentSourcePatches(native, invertLatexSourcePatches(original, patches))).toBe(
      original,
    );
    expect(files.get("main.tex")!.contents).toBe(parent);
  });

  it("does not materialize an untouched loop when typing at its preceding owner boundary", () => {
    const parent = root("Before.\\input{chapter}");
    const { files, assembled } = project(parent, [["chapter.tex", loop]]);
    const projection = projectLatexVisualDocument(assembled.source);
    const content = structuredClone(projection.content);
    for (const node of content.content![0]!.content ?? [])
      if (node.type === "text") node.text = node.text!.replace("Before.", "Before. More.");
    const change = applyLatexVisualDocumentChange(assembled.source, projection, content);
    if (!change) throw new Error("Boundary edit was refused");
    const plan = planVisualProjectEdit(assembled, change.edit, files, "main.tex");
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["main.tex"]);
    expect(applyDocumentSourcePatches(parent, plan.edits.get("main.tex")!.patches)).toBe(
      parent.replace("Before.", "Before. More."),
    );
    expect(files.get("chapter.tex")!.contents).toBe(loop);
    expect(change.materializedGenerator).toBe(false);
  });

  it("refuses generator and parent changes before either native file is mutated", () => {
    const parent = root("\\input{chapter}\n\nAfter.");
    const { files, assembled } = project(parent, [["chapter.tex", loop]]);
    const projection = projectLatexVisualDocument(assembled.source);
    const content = structuredClone(projection.content);
    appendOwnedText(content, "Paragraph 1.", " Edited.");
    appendOwnedText(content, "After.", " More.");
    const change = applyLatexVisualDocumentChange(assembled.source, projection, content);
    if (!change) throw new Error("Fixture conversion was refused before ownership planning");
    const plan = planVisualProjectEdit(assembled, change.edit, files, "main.tex");
    expect(plan.error).not.toBeNull();
    expect([...plan.edits.keys()]).toEqual([]);
    expect(files.get("main.tex")!.contents).toBe(parent);
    expect(files.get("chapter.tex")!.contents).toBe(loop);
  });
});

describe("PDF page anchors in a multi-file document", () => {
  const revision = (contents: string) =>
    `sha256:${bytesToHex(sha256(new TextEncoder().encode(contents)))}`;
  const chapter = "First chapter line.\n\nSecond page starts here.\n";
  const appendix = "An appendix that starts no page.\n";
  const root = document("Opening.\n\n\\input{chapter}\n\n\\input{appendix}\n\nClosing.");
  const compiled = {
    "main.tex": revision(root),
    "chapter.tex": revision(chapter),
    "appendix.tex": revision(appendix),
  };
  const build = (key: string, anchors: { page: number; relativePath: string; line: number }[]) => ({
    key,
    pageCount: anchors.length,
    anchors,
    sourceRevisions: compiled,
  });
  const words = (source: string, offset: number) => source.slice(offset, offset + 8);

  it("places a page that begins in an included file at its place in the document", () => {
    const { files, assembled } = project(root, [
      ["chapter.tex", chapter],
      ["appendix.tex", appendix],
    ]);
    const pages = build("build-1", [
      { page: 1, relativePath: "main.tex", line: 3 },
      { page: 2, relativePath: "chapter.tex", line: 3 },
    ]);
    const placed = placeBuildPageAnchors(pages, assembled, files)!;
    expect(placed.source).toBe(assembled.source);
    expect(
      placed.anchors.map(({ page, offset }) => [page, words(assembled.source, offset)]),
    ).toEqual([
      [1, "Opening."],
      [2, "Second p"],
    ]);
    // Kept for the build.
    expect(placeBuildPageAnchors(pages, assembled, files)).toBe(placed);
  });

  it("places nothing while any file of the document differs from what the build compiled", () => {
    // The appendix begins no page, but its unsaved text moves everything after it.
    const unsaved = project(root, [
      ["chapter.tex", chapter],
      ["appendix.tex", `${appendix}Unsaved.\n`],
    ]);
    const pages = build("build-2", [{ page: 1, relativePath: "chapter.tex", line: 1 }]);
    expect(placeBuildPageAnchors(pages, unsaved.assembled, unsaved.files)).toBeNull();
    // Saved back to the compiled text, the same build places its pages.
    const saved = project(root, [
      ["chapter.tex", chapter],
      ["appendix.tex", appendix],
    ]);
    expect(placeBuildPageAnchors(pages, saved.assembled, saved.files)?.anchors).toHaveLength(1);
  });
});

describe("include resolution as TeX reads it", () => {
  const files = (entries: Record<string, string>) =>
    new Map(Object.entries(entries).map(([path, contents]) => [path, nativeFile(contents, path)]));
  const absentUnless = (map: ReadonlyMap<string, VisualProjectFile>) => ({
    has: (path: string) => !map.has(path),
  });
  const assemble = (root: string, entries: Record<string, string>) => {
    const map = files(entries);
    return { map, assembled: assembleVisualProject(root, map, { absent: absentUnless(map) }) };
  };
  const ownerOf = (assembled: ReturnType<typeof assembleVisualProject>, needle: string) => {
    const offset = assembled.source.indexOf(needle);
    const span = assembled.spans.find((item) => item.from <= offset && offset < item.to);
    return span ? { path: span.path, at: span.sourceFrom + offset - span.from } : null;
  };

  it("resolves nested \\subimport and \\import* relative to the importing file", () => {
    const { assembled } = assemble("book/main.tex", {
      "book/main.tex": document("\\subimport*{parts/one/}{part}\n\\import{shared/}{note}"),
      "book/parts/one/part.tex": "Part.\n\\subimport{sections/}{intro}\n\\input{local}\n",
      "book/parts/one/sections/intro.tex": "Intro.\n",
      "book/parts/one/local.tex": "Local.\n",
      "book/shared/note.tex": "Note.\n",
    });
    expect(assembled.paths).toEqual([
      "book/main.tex",
      "book/parts/one/part.tex",
      "book/parts/one/sections/intro.tex",
      "book/parts/one/local.tex",
      "book/shared/note.tex",
    ]);
    expect(assembled.errors).toEqual([]);
    expect(assembled.incomplete).toBe(false);
    expect(assembled.source).toContain("Part.\nIntro.\n\nLocal.\n");
    expect(ownerOf(assembled, "Intro.")).toEqual({
      path: "book/parts/one/sections/intro.tex",
      at: 0,
    });
  });

  it("reads a nested subfile and inputs in imported files only where one file can be read", () => {
    // \subfile is \subimport: inside x/b.tex, \subfile{a} is x/a.tex, read by its whole path,
    // so a namesake beside the root is not a candidate.
    const wrapped = (main: string, body: string) =>
      `\\documentclass[${main}]{subfiles}\n\\begin{document}\n${body}\n\\end{document}`;
    const nested = assemble("main.tex", {
      "main.tex": document("\\subfile{x/b}"),
      "x/b.tex": wrapped("../main", "\\subfile{a}"),
      "x/a.tex": wrapped("../main", "Right."),
      "a.tex": wrapped("main", "Start."),
    });
    expect(nested.assembled.source).toContain("Right.");
    expect(nested.assembled.source).not.toContain("Start.");
    expect(nested.assembled.paths).toEqual(["main.tex", "x/b.tex", "x/a.tex"]);
    // An \input in an import searches the import directories, then where TeX runs. With one
    // file among them it is read. With a namesake in another, which one TeX reads depends on a
    // search Visual does not run: the command stays in place and neither file is editable.
    const outer = (extra: Record<string, string>) =>
      assemble("main.tex", {
        "main.tex": document("\\import{x/}{b}"),
        "x/b.tex": "\\subimport{d/}{c}\n",
        "x/d/c.tex": "\\input{a}\n",
        "x/a.tex": "Right.\n",
        ...extra,
      }).assembled;
    expect(ownerOf(outer({}), "Right.")).toEqual({ path: "x/a.tex", at: 0 });
    const ambiguous = outer({ "a.tex": "Start.\n" });
    expect(ambiguous.source).not.toContain("Right.");
    expect(ambiguous.source).not.toContain("Start.");
    expect(ambiguous.source).toContain("\\input{a}");
    expect(ambiguous.incomplete).toBe(true);
    // TeX reads `\import{x/}{b}` as x/b searched on the path list, x/x/b first: Visual waits to
    // know that file does not exist rather than guess.
    const imported = files({
      "main.tex": document("\\import{x/}{b}"),
      "x/b.tex": "\\input{a}\n",
      "x/a.tex": "Right.\n",
    });
    expect(assembleVisualProject("main.tex", imported).missing).toEqual(["x/x/b.tex"]);
    const known = assembleVisualProject("main.tex", imported, {
      absent: new Set(["x/x/b.tex", "x/x/b", "a.tex", "a"]),
    });
    expect(known.missing).toEqual([]);
    expect(known.paths).toEqual(["main.tex", "x/b.tex", "x/a.tex"]);
  });

  it("follows \\includefrom through its import path whatever \\includeonly prints", () => {
    for (const only of ["a", "x/a"]) {
      const { assembled } = assemble("main.tex", {
        "main.tex": `\\documentclass{book}\n\\usepackage{import}\n\\includeonly{${only}}\n\\begin{document}\n\\includefrom{x/}{a}\n\\end{document}`,
        "x/a.tex": "Chapter.\n",
      });
      expect(assembled.source).toContain("Chapter.");
      expect(assembled.paths).toEqual(["main.tex", "x/a.tex"]);
    }
  });

  it("reads a subfile's inputs from where TeX runs, not a doubled subfile path", () => {
    const { assembled } = assemble("main.tex", {
      "main.tex": document("\\subfile{chapters/one}"),
      "chapters/one.tex":
        "\\documentclass[../main]{subfiles}\n\\begin{document}\n\\input{chapters/figure}\n\\end{document}\n",
      "chapters/figure.tex": "Figure text.\n",
    });
    expect(assembled.paths).toContain("chapters/figure.tex");
    expect(assembled.paths).not.toContain("chapters/chapters/figure.tex");
    expect(assembled.source).toContain("Figure text.");
  });

  it("finds paths with spaces, Unicode, dots, ./ and ../ segments and explicit extensions", () => {
    const { assembled } = assemble("src/main.tex", {
      "src/main.tex": document(
        '\\input{"my chapter"}\n\\input{./内容/第一章.tex}\n\\input{../shared/0.3-notes}\n\\input{style.sty}\n\\input plain\n',
      ),
      "src/my chapter.tex": "Spaced.\n",
      "src/内容/第一章.tex": "Unicode.\n",
      "shared/0.3-notes.tex": "Dotted.\n",
      "src/style.sty": "% style\n",
      "src/plain.tex": "Bare.\n",
    });
    expect(assembled.missing).toEqual([]);
    expect(assembled.absent).toEqual([]);
    for (const text of ["Spaced.", "Unicode.", "Dotted.", "% style", "Bare."])
      expect(assembled.source).toContain(text);
  });

  it("reads a quoted bare \\input name whole and keeps a name that runs on in place", () => {
    // The review's probe: `\input "a b" ` names a b.tex, not a.tex.
    const root = document('\\input "a b" \n\n\\input{"a b"}\n\n\\input a\\relax\n\n\\input a%\nb');
    const { assembled } = assemble("main.tex", {
      "main.tex": root,
      "a b.tex": "Real.\n",
      "a.tex": "Start.\n",
    });
    expect(assembled.source).not.toContain("Start.");
    expect(assembled.source).not.toContain('b"');
    expect(assembled.source.split("Real.")).toHaveLength(3);
    expect(assembled.paths).toEqual(["main.tex", "a b.tex"]);
    // `\input a\relax` and `\input a%` followed by `b` are names TeX finishes later.
    expect(assembled.incomplete).toBe(true);
    expect(assembled.source).toContain("\\input a\\relax");
    expect(assembled.source).toContain("\\input a%\nb");
  });

  it("joins a commented file name without selecting its spaced neighbour", () => {
    for (const line of ["\n", "\r\n"]) {
      const root = document(`\\input{c% } ignored${line}  name}`);
      const result = assemble("main.tex", {
        "main.tex": root,
        "cname.tex": "Right.\n",
        "c name.tex": "Wrong.\n",
      }).assembled;
      expect(result.paths).toContain("cname.tex");
      expect(result.paths).not.toContain("c name.tex");
      expect(result.source).toContain("Right.");
    }
  });

  it("reads a run of spaces in a name as one, and chooses no file spelled with the run", () => {
    // The review's probe (N3): `\input{a  name}` reads a name.tex; a  name.tex beside it is
    // another file, and with both there neither is shown or saved.
    const root = document('\\input{a  name}\n\\input{"b \n  c"}');
    const both = assemble("main.tex", {
      "main.tex": root,
      "a name.tex": "One space.\n",
      "a  name.tex": "Two spaces.\n",
      "b c.tex": "Joined.\n",
    }).assembled;
    expect(both.source).not.toMatch(/One space\.|Two spaces\./u);
    expect(both.source).toContain("\\input{a  name}");
    expect(both.source).toContain("Joined.");
    expect(both.incomplete).toBe(true);
    const one = assemble("main.tex", { "main.tex": root, "a name.tex": "One space.\n" }).assembled;
    expect(one.source).toContain("One space.");
    const spelled = assemble("main.tex", { "main.tex": root, "a  name.tex": "Two spaces.\n" });
    expect(spelled.assembled.source).not.toContain("Two spaces.");
  });

  it("tries name.tex before the bare name, as \\input does", () => {
    const first = assembleVisualProject(
      "main.tex",
      files({ "main.tex": document("\\input{notes}") }),
    );
    expect(first.missing).toEqual(["notes.tex"]);
    const map = files({ "main.tex": document("\\input{notes}"), notes: "Bare file.\n" });
    const second = assembleVisualProject("main.tex", map, {
      absent: new Set(["notes.tex"]),
    });
    expect(second.missing).toEqual([]);
    expect(second.source).toContain("Bare file.");
  });

  it("reports a project with an unreadable subfile or import as incomplete", () => {
    for (const [include, path] of [
      ["\\subfile{chapter}", "chapter.tex"],
      ["\\import{dir/}{chapter}", "dir/chapter.tex"],
    ] as const) {
      const map = files({ "main.tex": document(include) });
      const options = { absent: absentUnless(map), unreadable: new Set([path]) };
      const done = assembleLatexProject("main.tex", map, options).document;
      expect([include, done.incomplete, done.missing]).toEqual([include, true, []]);
    }
  });

  it("keeps an include in place where its lookup is not the one Visual knows", () => {
    const opened = (entries: Record<string, string>, unreadable: readonly string[] = []) => {
      const map = files({ "a.tex": "Start.\n", ...entries });
      return assembleLatexProject("main.tex", map, {
        absent: absentUnless(map),
        unreadable: new Set(unreadable),
      }).document;
    };
    const locked = (assembled: ReturnType<typeof opened>, command: string) => {
      expect(assembled.source).toContain(command);
      expect(assembled.source).not.toContain("Start.");
      expect(assembled.spans.map((span) => span.path)).toEqual(
        expect.not.arrayContaining(["a.tex", "x/a.tex"]),
      );
      expect(assembled.incomplete).toBe(true);
    };
    // The review's probes. A bare \input goes to TeX's primitive, which ignores the import's
    // search list: inside an import it is not the lookup LaTeX's \input makes.
    locked(
      opened({
        "main.tex": document("\\usepackage{import}\\import{x/}{b}"),
        "x/b.tex": '\\input "a" \n',
        "x/a.tex": "Inner.\n",
      }),
      '\\input "a" ',
    );
    // A search path, set in the document or a package: TeX tries the literal name first, so
    // the file beside the root is read and its namesake on the path never is. A package the
    // workspace could not read leaves the include commands unknown.
    const searched = (preamble: string, extra: Record<string, string> = {}, denied = false) =>
      opened(
        {
          "main.tex": `\\documentclass{article}\n${preamble}\n\\begin{document}\n\\input{a}\n\\end{document}`,
          "shared/a.tex": "Shared.\n",
          ...extra,
        },
        denied ? ["notes.sty"] : [],
      );
    for (const assembled of [
      searched("\\makeatletter\\def\\input@path{{shared/}}\\makeatother"),
      searched("\\makeatletter\\g@addto@macro\\input@path{{shared/}}\\makeatother"),
      searched("\\usepackage{notes}", {
        "notes.sty": "\\RequirePackage{paths}\n",
        "paths.sty": "\\def\\input@path{{shared/}}\n",
      }),
    ]) {
      expect(assembled.source).toContain("Start.");
      expect(assembled.source).not.toContain("Shared.");
    }
    locked(searched("\\usepackage{notes}", {}, true), "\\input{a}");
    // Any `\if…`, a flag a package declares, a macro that may take its branches as arguments
    // or an argument test the document declares: what it covers, up to its `\fi` or else the
    // end of the file, is not proved.
    for (const body of [
      "\\usepackage{flags}\n\\ifdraft{}\n\n\\input{a}\n\n\\fi",
      "\\newif\\ifthenelse\\ifthenelse{\\boolean{draft}}{}{}\n\\input{a}",
      "\\ifoot{Page}\n\\input{a}",
    ])
      locked(
        opened({ "main.tex": document(body), "flags.sty": "\\newif\\ifdraft\n" }),
        "\\input{a}",
      );
    // A documented argument test before its arguments is a command: no `\fi` closes it.
    expect(
      opened({ "main.tex": document("\\ifthenelse{\\boolean{draft}}{}{}\n\\input{a}") }).source,
    ).toContain("Start.");
    // Neighbours that stay as they were: a bare \input outside an import, a package that sets
    // no search path, and a condition closed before the include.
    for (const body of [
      "\\input a \n",
      "\\usepackage{notes}\n\\input{a}",
      "\\ifdefined\\note\\else\\fi\n\\input{a}",
    ]) {
      const assembled = opened({
        "main.tex": document(body),
        "notes.sty": "\\newcommand{\\note}{Note}\n",
      });
      expect(assembled.source).toContain("Start.");
      expect(assembled.paths).toEqual(["main.tex", "a.tex"]);
    }
  });

  it("marks a loop body's inputs as unknown and reads a package's own input as the package's", () => {
    const map = files({
      "main.tex": document("\\loop\\input{a}\\iffalse\\repeat"),
      "a.tex": "Start.\n",
    });
    const looped = assembleLatexProject("main.tex", map, { absent: absentUnless(map) }).document;
    expect(looped.paths).toEqual(["main.tex"]);
    expect(looped.incomplete).toBe(true);
    // A package's own input is the package's to read: neither followed nor saved here.
    const own = files({
      "main.tex": document("Body.").replace("\\begin", "\\usepackage{notes}\n\\begin"),
      "notes.sty": "\\input{a}\n",
      "a.tex": "Start.\n",
    });
    const read = assembleLatexProject("main.tex", own, { absent: absentUnless(own) });
    expect(read.document.paths).toEqual(["main.tex"]);
    expect(latexProjectOwners("main.tex", read)).toEqual(new Set(["main.tex", "notes.sty"]));
  });

  it("locks the includes of a project that may read them otherwise: the re-check's probes", () => {
    const opened = (root: string, entries: Record<string, string>, unreadable: string[] = []) => {
      const map = files({ "a.tex": "Wrong.\n", "shared/a.tex": "Right.\n", ...entries });
      return assembleLatexProject(root, map, {
        absent: absentUnless(map),
        unreadable: new Set(unreadable),
      }).document;
    };
    const article = (preamble: string, body: string) =>
      `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`;
    const locked = (assembled: ReturnType<typeof opened>) => {
      expect(assembled.source).not.toMatch(/Wrong\.|Right\.|Shown\./u);
      expect(assembled.spans.map((span) => span.path)).not.toContain("a.tex");
      expect(assembled.incomplete).toBe(true);
    };
    const imported = { "x/b.tex": "\\input{a}\n" };
    // 1. A package the workspace could not read leaves the include commands unknown. A search
    // path set by a macro, or by the main document of a subfile opened on its own, changes no
    // literal name TeX finds: the file beside the root is read, never the one on the path.
    locked(
      opened(
        "main.tex",
        {
          "main.tex": article("\\usepackage{import}\\usepackage{notes}", "\\import{x/}{b}"),
          "notes.sty": "\\def\\input@path{{shared/}}\n",
          ...imported,
        },
        ["notes.sty"],
      ),
    );
    for (const searched of [
      opened("main.tex", {
        "main.tex": article(
          "\\usepackage{import}\\makeatletter\\newcommand{\\findchapters}{\\def\\input@path{{shared/}}}\\makeatother\\findchapters",
          "\\import{x/}{b}",
        ),
        ...imported,
      }),
      opened("part.tex", {
        "main.tex": article("\\usepackage{subfiles}\\usepackage{notes}", "\\subfile{part}"),
        "notes.sty": "\\def\\input@path{{shared/}}\n",
        "part.tex":
          "\\documentclass[main]{subfiles}\n\\begin{document}\n\\input{a}\n\\end{document}",
      }),
    ]) {
      expect(searched.source).toContain("Wrong.");
      expect(searched.source).not.toContain("Right.");
    }
    // 2. A condition is read by what TeX does, not by its name: a flag a package declares, one
    // the root declares, and a name let to one, with a brace group after it or not.
    for (const [preamble, open] of [
      ["\\usepackage{flags}", "\\ifblank"],
      ["\\newif\\ifblank", "\\ifblank"],
      ["\\newif\\ifdraft\\let\\draftmode\\ifdraft", "\\draftmode"],
    ] as const)
      for (const braces of ["", "{x}"])
        locked(
          opened("main.tex", {
            "main.tex": article(preamble, `${open}${braces}\n\n\\input{a}\n\n\\fi`),
            "flags.sty": "\\newif\\ifblank\n",
          }),
        );
    // 3. A package that replaces \input or \include. A class that sets the search path changes
    // no literal name TeX finds.
    // (`\includeonly` only chooses what is printed: the file `\include` names is the same.)
    for (const [preamble, body, notes] of [
      ["\\usepackage{notes}", "\\input{a}", "\\renewcommand{\\input}[1]{}\n"],
      ["\\usepackage{notes}", "\\include{a}", "\\renewcommand{\\include}[1]{\\input{shared/#1}}\n"],
    ] as const)
      locked(opened("main.tex", { "main.tex": article(preamble, body), "notes.sty": notes }));
    expect(
      opened("main.tex", {
        "main.tex": article("", "\\input{a}").replace("{article}", "{thesis}"),
        "thesis.cls": "\\LoadClass{article}\n\\def\\input@path{{shared/}}\n",
      }).source,
    ).toContain("Wrong.");
    // An include kept in place whose file may change what later ones read keeps them in place:
    // one with an unknown input of its own, one it may not read, one that changes \input.
    for (const [inner, unreadable] of [
      ["\\input{\\dest}\n", []],
      ["Grouped.\n", ["grouped.tex"]],
      ["\\renewcommand{\\input}[1]{}\n", []],
    ] as const) {
      const kept = opened(
        "main.tex",
        {
          "main.tex": article("", "{\\small\\input{grouped}}\n\\input{a}"),
          ...(unreadable.length ? {} : { "grouped.tex": inner }),
        },
        [...unreadable],
      );
      locked(kept);
      expect(kept.source).toContain("\\input{grouped}");
    }
    // 8. A document ended inside an input ends for its parents too.
    const ended = opened("main.tex", {
      "main.tex": article("", "\\input{finish}\n\\input{a}"),
      "finish.tex": "Finish.\n\\end{document}\n",
    });
    expect(ended.source).toContain("Finish.");
    expect(ended.paths).toEqual(["main.tex", "finish.tex"]);
    expect(ended.source).not.toContain("Wrong.");
    expect(ended.spans.map((span) => span.path)).not.toContain("a.tex");
  });

  it("still opens the includes of an ordinary project", () => {
    const opened = (root: string, entries: Record<string, string>) => {
      const map = files(entries);
      return assembleLatexProject(root, map, { absent: absentUnless(map) });
    };
    const article = (preamble: string, body: string) =>
      `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`;
    for (const [main, extra, followed] of [
      [
        article("", "\\input{chapters/intro}"),
        { "chapters/intro.tex": "Intro.\n" },
        "chapters/intro.tex",
      ],
      [article("\\includeonly{a}", "\\include{a}"), { "a.tex": "Intro.\n" }, "a.tex"],
      // A grouped include that names no file yet, like a bibliography before the first build.
      [article("", "{\\small\\input{main.bbl}}\n\\input{a}"), { "a.tex": "Intro.\n" }, null],
      // A package that reads build outputs and installed files only.
      [
        article("\\usepackage{notes}", "\\input{a}"),
        {
          "notes.sty":
            '\\InputIfFileExists{\\jobname.pre}{}{}\n\\input{glyphtounicode}\n\\newcommand\\asy{\\@@input"\\AsyFile.tex"\\relax}\n\\newcommand\\code{\\input{\\jobname.pyg}}\n',
          "a.tex": "Intro.\n",
        },
        "a.tex",
      ],
      [
        article("\\usepackage{subfiles}", "\\subfile{part}"),
        {
          "part.tex": "\\documentclass[main]{subfiles}\n\\begin{document}\nIntro.\n\\end{document}",
        },
        "part.tex",
      ],
      [
        article("\\usepackage{import}", "\\import{dir/}{file}"),
        { "dir/file.tex": "Intro.\n" },
        "dir/file.tex",
      ],
      [
        article("\\usepackage{theorems}", "\\begin{claim}Intro.\\end{claim}"),
        { "theorems.sty": "\\newtheorem{claim}{Claim}\n" },
        null,
      ],
    ] as const) {
      const { document: assembled, context } = opened("main.tex", { "main.tex": main, ...extra });
      expect(assembled.source).toContain("Intro.");
      expect(assembled.changesIncludes).toBe(false);
      expect(context.changesIncludes).toBe(false);
      if (followed) {
        expect(assembled.incomplete).toBe(false);
        expect(assembled.paths).toEqual(["main.tex", followed]);
      }
    }
    // A chapter a package reads too opens like any other: TeX reads the same file.
    const shared = opened("main.tex", {
      "main.tex": article("\\usepackage{notes}", "\\input{a}\n\\input{b}"),
      "notes.sty": "\\InputIfFileExists{\\jobname-a}{}{}\n\\input{a}\n",
      "a.tex": "Shared.\n",
      "b.tex": "Intro.\n",
    }).document;
    expect(shared.source).toContain("Shared.");
    expect(shared.source).toContain("Intro.");
    // A search path with no file beside the root: the include stays in place, and the build
    // may read a file Visual does not know.
    const searched = opened("main.tex", {
      "main.tex": article(
        "\\makeatletter\\def\\input@path{{dir/}}\\makeatother",
        "Intro.\n\\input{a}",
      ),
      "dir/a.tex": "Other.\n",
    }).document;
    expect(searched.errors).toEqual([]);
    expect(searched.source).toContain("Intro.");
    expect(searched.source).toContain("\\input{a}");
    expect(searched.incomplete).toBe(true);
  });

  it("keeps an include whose path uses a macro in place, whatever the macro holds", () => {
    // The review's probes: a value a skipped loop body or an unread package may change. No
    // value is modelled, so none can be stale: the command stays in place and nothing opens.
    const opened = (preamble: string, extra: Record<string, string> = {}, unreadable = false) => {
      const map = files({
        "main.tex": `\\documentclass{article}\n${preamble}\n\\begin{document}\n\\input{\\dest}\n\\end{document}`,
        "a.tex": "Start.\n",
        "b.tex": "Right.\n",
        ...extra,
      });
      return assembleVisualProject("main.tex", map, {
        absent: absentUnless(map),
        ...(unreadable ? { unreadable: new Set(["notes.sty"]) } : {}),
      });
    };
    for (const assembled of [
      opened("\\def\\dest{a}\\loop\\def\\dest{b}\\iffalse\\repeat"),
      opened("\\def\\dest{a}\\usepackage{notes}", {}, true),
      opened("\\def\\dest{b}\\edef\\saved{\\dest}"),
      opened("\\newcommand{\\dest}{a}"),
    ]) {
      expect(assembled.paths).toEqual(["main.tex"]);
      expect(assembled.missing).toEqual([]);
      expect(assembled.incomplete).toBe(true);
      expect(assembled.source).toContain("\\input{\\dest}");
    }
    // The same in an import's directory.
    const imported = assemble("main.tex", {
      "main.tex": document("\\def\\dir{x/}\\import{\\dir}{a}"),
      "x/a.tex": "Never.\n",
    }).assembled;
    expect(imported.paths).toEqual(["main.tex"]);
    expect(imported.incomplete).toBe(true);
  });

  it("keeps an include with an unprovable macro path in place as the parent's source", () => {
    const root =
      "\\documentclass{book}\n\\newcommand{\\dir}{a}\n\\ifdraft\\renewcommand{\\dir}{b}\\fi\n\\newcommand{\\file}[1]{#1}\n\\begin{document}\n\\input{ok}\n\n\\input{\\dir/x}\n\n\\input{\\file{y}}\n\n\\input{\\unknown/z}\n\\end{document}";
    const { map, assembled } = assemble("main.tex", { "main.tex": root, "ok.tex": "Fine.\n" });
    expect(assembled.errors).toEqual([]);
    expect(assembled.incomplete).toBe(true);
    expect(assembled.source).toBe(root.replace("\\input{ok}", "Fine.\n"));
    expect(ownerOf(assembled, "\\input{\\dir/x}")).toEqual({
      path: "main.tex",
      at: root.indexOf("\\input{\\dir/x}"),
    });
    // The kept command is protected source, and an edit beside it routes to its owner.
    const patch = replacement(assembled.source, "Fine.", "Finer.");
    const plan = planVisualProjectEdit(
      assembled,
      { source: assembled.source, patches: [patch] },
      map,
      "main.tex",
    );
    expect(applyDocumentSourcePatches("Fine.\n", plan.edits.get("ok.tex")!.patches)).toBe(
      "Finer.\n",
    );
  });

  it("keeps an include inside a group or condition in place and follows later ones past a plain file", () => {
    const root = document(
      "\\input{first}\n\n{\\small\\input{grouped}}\n\n\\ifanswers\n\\input{answers}\n\\fi\n\n\\input{last}\n\n$a \\iff b$\n\n\\iftoggle{x}{\\input{toggled}}{}",
    );
    const { assembled } = assemble("main.tex", {
      "main.tex": root,
      "first.tex": "First.\n",
      "grouped.tex": "Grouped.\n",
      "answers.tex": "Answers.\n",
      "toggled.tex": "Toggled.\n",
      "last.tex": "Last.\n",
    });
    expect(assembled.errors).toEqual([]);
    // The kept files are read for what they do; none changes what later includes read.
    expect(assembled.paths).toEqual([
      "main.tex",
      "first.tex",
      "grouped.tex",
      "answers.tex",
      "last.tex",
      "toggled.tex",
    ]);
    expect(assembled.incomplete).toBe(true);
    expect(assembled.source).toBe(
      root.replace("\\input{first}", "First.\n").replace("\\input{last}", "Last.\n"),
    );
    expect(assembled.spans.map((span) => span.path)).not.toContain("grouped.tex");
    const projection = projectLatexVisualDocument(assembled.source);
    // The conditional, include and all, is one locked piece in place.
    const locked = projection.blocks.flatMap((block) =>
      block.node.type === "latexRawBlock"
        ? [String(block.node.attrs?.raw)]
        : (block.node.content ?? []).flatMap((child) =>
            child.attrs?.name === "source" ? [String(child.attrs.raw)] : [],
          ),
    );
    expect(locked).toContain("\\ifanswers\n\\input{answers}\n\\fi");
    expect(projection.blocks.some((block) => block.source === "First.")).toBe(true);
    expect(projection.blocks.some((block) => block.source === "Last.")).toBe(true);
  });

  it("keeps an include in a skipped branch in place, whatever follows the condition", () => {
    // The review's probe: `\iffalse{}` is TeX's own condition, not a macro reading `{}`.
    const root = document(
      "\\iffalse{}\n\n\\input{a}\n\n\\fi\n\n\\input{b}\n\n\\newif\\ifshow\n\\ifshow{\\input{a}}\\fi",
    );
    const { assembled } = assemble("main.tex", {
      "main.tex": root,
      "a.tex": "Start.\n",
      "b.tex": "Shown.\n",
    });
    // a.tex is read for what it does under `\ifshow`, never shown.
    expect(assembled.paths).toEqual(["main.tex", "b.tex", "a.tex"]);
    expect(assembled.incomplete).toBe(true);
    expect(assembled.source).not.toContain("Start.");
  });

  it("reads the rest of an \\endinput line and marks inputs it does not follow", () => {
    const { assembled } = assemble("main.tex", {
      "main.tex": document("\\input{gate}"),
      "gate.tex": "Text.\\endinput\\input{chapter}\nIgnored.\n",
      "chapter.tex": "Chapter.\n",
    });
    expect(assembled.paths).toEqual(["main.tex", "gate.tex", "chapter.tex"]);
    expect(assembled.source).toContain("Chapter.");
    expect(assembled.source).not.toContain("Ignored.");
    expect(assembled.incomplete).toBe(false);
    const other = assemble("main.tex", {
      "main.tex": document("\\InputIfFileExists{chapter.tex}{}{}"),
      "chapter.tex": "Chapter.\n",
    }).assembled;
    expect(other.incomplete).toBe(true);
  });

  it("edits or deletes an include kept in place in its parent alone, byte for byte", () => {
    // The review's probe and its neighbours: missing, refused, macro path, two candidates.
    const cases: [string, Record<string, string>, string[]][] = [
      ["\\input{chapters/gone}", {}, []],
      ["\\input{locked}", { "locked.tex": "Locked.\n" }, ["locked.tex"]],
      ["\\input{\\dest}", { "a.tex": "A.\n" }, []],
      [
        "\\import{x/}{b}",
        { "x/b.tex": "\\input{a}\n", "x/a.tex": "Inner.\n", "a.tex": "Outer.\n" },
        [],
      ],
    ];
    for (const [command, entries, unreadable] of cases) {
      const root = document(`Before.\n\n${command}\n\nAfter.`);
      const map = files({ "main.tex": root, ...entries });
      for (const path of unreadable) map.delete(path);
      const assembled = assembleVisualProject("main.tex", map, {
        absent: { has: (path) => !map.has(path) && !unreadable.includes(path) },
        unreadable: new Set(unreadable),
      });
      // The command is the parent's own text, wherever it leads.
      const inPlace = command.startsWith("\\import") ? "\\input{a}" : command;
      const shown = assembled.source.indexOf(inPlace);
      expect(shown).toBeGreaterThanOrEqual(0);
      const owner = inPlace === command ? "main.tex" : "x/b.tex";
      for (const replacement of ["", "\\input{other}"]) {
        const plan = planVisualProjectEdit(
          assembled,
          {
            source: assembled.source,
            patches: [
              { start: shown, end: shown + inPlace.length, expected: inPlace, replacement },
            ],
          },
          map,
          "main.tex",
        );
        expect(plan.error).toBeNull();
        expect([...plan.edits.keys()]).toEqual([owner]);
        const before = map.get(owner)!.contents;
        expect(applyDocumentSourcePatches(before, plan.edits.get(owner)!.patches)).toBe(
          before.replace(inPlace, replacement),
        );
      }
    }
  });

  it("keeps a missing file's include in place once the file is known not to exist", () => {
    const root = document("Before.\n\n\\include{gone}\n\nAfter.");
    const waiting = assembleVisualProject("main.tex", files({ "main.tex": root }));
    expect(waiting.missing).toEqual(["gone.tex"]);
    const { assembled } = assemble("main.tex", { "main.tex": root });
    expect(assembled.missing).toEqual([]);
    expect(assembled.absent).toEqual(["gone.tex"]);
    expect(assembled.paths).toEqual(["main.tex"]);
    expect(assembled.incomplete).toBe(false);
    expect(assembled.source).toBe(root);
  });

  it("follows every \\include whatever \\includeonly prints, in a condition or a package", () => {
    // \includeonly chooses what is typeset, never which file \include names.
    for (const [preamble, notes] of [
      ["\\includeonly{one.tex,three}", ""],
      ["\\newif\\ifdefineChapter\n\\ifdefineChapter\n\\includeonly{three}\n\\fi", ""],
      ["\\iftrue\\includeonly{two}\\fi", ""],
      ["\\usepackage{notes}", "\\includeonly{two}\n"],
    ] as const) {
      const { assembled } = assemble("main.tex", {
        "main.tex": `\\documentclass{book}\n${preamble}\n\\begin{document}\n\\include{one}\n\\include{two}\n\\include{three}\n\\end{document}`,
        "notes.sty": notes,
        "one.tex": "One.\n",
        "two.tex": "Two.\n",
        "three.tex": "Three.\n",
      });
      expect(assembled.source).toMatch(/One\.[\s\S]*Two\.[\s\S]*Three\./u);
      expect(assembled.paths).toEqual(["main.tex", "one.tex", "two.tex", "three.tex"]);
      expect(assembled.changesIncludes).toBe(false);
    }
  });

  it("does not treat an include inside a macro definition as read there", () => {
    const root =
      "\\documentclass{book}\n\\newcommand{\\fig}[1]{\\subimport*{figures/}{#1.pdf_t}}\n\\begin{document}\nText.\n\\end{document}";
    const { assembled } = assemble("main.tex", { "main.tex": root });
    expect(assembled.source).toBe(root);
    expect(assembled.absent).toEqual([]);
    expect(assembled.incomplete).toBe(true);
  });

  // A backtracking literal check never finished on this body.
  it("reads a long definition body that is not literal", () => {
    const body = `${"\\relax".repeat(40)}\\^`;
    const root = document(`\\def\\lines{${body}}\n\\input{\\lines}\nText.`);
    const { assembled } = assemble("main.tex", { "main.tex": root });
    expect(assembled.source).toBe(root);
    expect(assembled.incomplete).toBe(true);
  });

  it("reads the chapters after a closed \\loop and keeps those in an unclosed one in place", () => {
    // The review's probe, and the shape of the pathology book's preamble.
    const closed = assemble("main.tex", {
      "main.tex": `\\newcount\\mycount\\loop\\advance\\mycount by1\\ifnum\\mycount<2\\repeat\n${document("\\input{chapter}")}`,
      "chapter.tex": "Text.\n",
    }).assembled;
    expect(closed.source).toContain("Text.");
    expect(closed.incomplete).toBe(false);
    const open = assemble("main.tex", {
      "main.tex": document("\\loop\\ifnum1<2\n\n\\input{chapter}"),
      "chapter.tex": "Text.\n",
    }).assembled;
    expect(open.source).toContain("\\input{chapter}");
    expect(open.incomplete).toBe(true);
  });

  it("reads a root-relative \\input inside nested imports where TeX finds it", () => {
    // The tester's shape: TeX tries part1/sec/part1/sec/species.tex, then part1/part1/sec/…,
    // then part1/sec/species.tex from where it runs.
    const { assembled, map } = assemble("main.tex", {
      "main.tex": document("\\import{part1/}{baseline}"),
      "part1/baseline.tex": "\\subimport{sec/}{vegetation}\n",
      "part1/sec/vegetation.tex": "\\input{part1/sec/species}\n",
      "part1/sec/species.tex": "Species.\n",
    });
    expect(map.has("part1/sec/part1/sec/species.tex")).toBe(false);
    expect(assembled.source).toContain("Species.");
    expect(assembled.paths).toContain("part1/sec/species.tex");
    expect(assembled.absent).toContain("part1/sec/part1/sec/species.tex");
  });

  it("keeps an include of a file with unreadable inline code in place and opens the rest", () => {
    // The review's probe: an included file with `\\verb|oops` blocked the whole document.
    const { assembled } = assemble("main.tex", {
      "main.tex": document("Before.\n\n\\input{a}\n\nAfter."),
      "a.tex": "\\verb|oops\n",
    });
    expect(assembled.errors).toEqual([]);
    expect(assembled.source).toContain("\\input{a}");
    expect(assembled.source).toContain("After.");
    expect(assembled.incomplete).toBe(true);
    expect(assembled.paths).toContain("a.tex");
  });

  it("keeps an include of a file it may not read in place, trying no other file", () => {
    const map = files({
      "main.tex": document("Before.\n\n\\input{locked}"),
      locked: "Elsewhere.\n",
    });
    const assembled = assembleVisualProject("main.tex", map, {
      // Not missing: it is there, and the workspace refused the read.
      absent: { has: (path: string) => !map.has(path) && path !== "locked.tex" },
      unreadable: new Set(["locked.tex"]),
    });
    expect(assembled.source).toContain("\\input{locked}");
    expect(assembled.source).not.toContain("Elsewhere.");
    expect(assembled.missing).toEqual([]);
    expect(assembled.paths).toContain("locked.tex");
    expect(assembled.incomplete).toBe(true);
  });

  it("names a file TeX tries first even when it reads a later one", () => {
    // Inside \subimport{d/}, \input{a} tries d/a.tex before a.tex: created later, it is read.
    const { assembled } = assemble("main.tex", {
      "main.tex": document("\\subimport{d/}{c}"),
      "d/c.tex": "\\input{a}\n",
      "a.tex": "Fallback.\n",
    });
    expect(assembled.source).toContain("Fallback.");
    expect(assembled.absent).toContain("d/a.tex");
  });

  it("asks for no more chapters once the text read reaches its limit", () => {
    // The review's probe: 80 chapters, the first 64 read at 100,000 characters each.
    const names = Array.from({ length: 80 }, (_, index) => `c${index}`);
    const chapters = (size: number) =>
      files({
        "main.tex": document(names.map((name) => `\\input{${name}}`).join("\n")),
        ...Object.fromEntries(names.slice(0, 64).map((name) => [`${name}.tex`, "x".repeat(size)])),
      });
    const large = assembleVisualProject("main.tex", chapters(100_000));
    expect(large.missing).toEqual([]);
    expect(large.incomplete).toBe(true);
    const shown = new Set(large.spans.flatMap((span) => (span.path ? [span.path] : [])));
    expect(shown.size - 1).toBeLessThanOrEqual(40);
    expect(large.source).toContain("\\input{c79}");
    // Small chapters are all asked for.
    const small = assembleVisualProject("main.tex", chapters(10));
    expect(small.missing).toEqual(names.slice(64).map((name) => `${name}.tex`));
  });

  it("bounds the files, the text and the path expansion one assembly may reach", () => {
    // The review's probes. 5,000 chapters not read yet: asked for in batches, never all at once,
    // and never more than a bounded number in all.
    const many = files({
      "main.tex": document(
        Array.from({ length: 5000 }, (_, index) => `\\input{p${index}}`).join("\n"),
      ),
    });
    const gone = new Set<string>();
    let cold = assembleVisualProject("main.tex", many, { absent: gone });
    expect(cold.missing.length).toBeLessThanOrEqual(64);
    let asked = 0;
    while (cold.missing.length > 0) {
      asked += cold.missing.length;
      for (const path of cold.missing) gone.add(path);
      cold = assembleVisualProject("main.tex", many, { absent: gone });
    }
    expect(asked).toBeLessThanOrEqual(1024);
    // The rest stay in place and the document opens.
    expect(cold.incomplete).toBe(true);
    expect(cold.source).toContain("\\input{p4999}");

    // Four large chapters and the parent's text after them: the parent's text is kept, so the
    // last chapter stays in place.
    const large = assemble("main.tex", {
      "main.tex": document(`\\input{a}\\input{a}\\input{a}\\input{a}${"x".repeat(300_000)}`),
      "a.tex": "y".repeat(990_000),
    }).assembled;
    expect(large.source.length).toBeLessThanOrEqual(4_000_000);
    expect(large.source).toContain("\\input{a}");
    expect(large.incomplete).toBe(true);

    // A path macro that doubles itself is unknown before it is built.
    const doubled = assemble("main.tex", {
      "main.tex": `\\def\\dup{${"\\dup".repeat(10)}}\n${document("\\input{\\dup}")}`,
      "dup.tex": "Never.",
    }).assembled;
    expect(doubled.incomplete).toBe(true);
    expect(doubled.missing).toEqual([]);
    expect(doubled.source).toContain("\\input{\\dup}");
    // So is one that names itself.
    const itself = assemble("main.tex", {
      "main.tex": `\\def\\self{\\self}\n${document("\\input{\\self}")}`,
    }).assembled;
    expect(itself.incomplete).toBe(true);
    expect(itself.missing).toEqual([]);
  });

  it("opens a project with hundreds of includes, keeping a circular one in place", () => {
    const entries: Record<string, string> = {
      "main.tex": document(
        Array.from({ length: 600 }, (_, index) => `\\input{part${index}}`).join("\n"),
      ),
    };
    for (let index = 0; index < 600; index++) entries[`part${index}.tex`] = `Part ${index}.\n`;
    entries["part7.tex"] = "Part 7.\n\\input{main}\n";
    const { assembled } = assemble("main.tex", entries);
    expect(assembled.errors).toEqual([]);
    expect(assembled.paths).toHaveLength(601);
    expect(assembled.incomplete).toBe(false);
    expect(assembled.source).toContain("Part 599.");
    expect(assembled.source).toContain("Part 7.\n\\input{main}\n");
  });
});

describe("a project's includes, found as Visual asks for them", () => {
  const article = (preamble: string, body: string) =>
    `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
  /** The request loop Visual runs: the root alone, then each batch it asks for answered. */
  const discover = (all: Record<string, string>, root = "main.tex") => {
    const map = new Map<string, VisualProjectFile>([[root, nativeFile(all[root]!, root)]]);
    const absent = new Set<string>();
    for (let round = 0; round < 64; round++) {
      const project = assembleLatexProject(root, map, { absent });
      const asked = [...project.document.missing, ...project.context.missing];
      if (asked.length === 0) return project;
      for (const path of asked)
        if (all[path] === undefined) absent.add(path);
        else map.set(path, nativeFile(all[path], path));
    }
    throw new Error("Discovery did not settle");
  };
  /** The same project with every file given at once. */
  const upfront = (all: Record<string, string>, root = "main.tex") => {
    const map = new Map(Object.entries(all).map(([path, text]) => [path, nativeFile(text, path)]));
    return assembleLatexProject(root, map, {
      absent: { has: (path: string) => !map.has(path) },
    });
  };
  const followed = (project: ReturnType<typeof discover>, root = "main.tex") => [
    ...new Set(project.document.spans.flatMap((span) => (span.path === root ? [] : [span.path]))),
  ];

  it("rechecks includes and ownership as a draft changes and returns to its original text", () => {
    const files = new Map([
      ["main.tex", nativeFile("\\input{chapter}\n\\input{end}", "main")],
      ["chapter.tex", nativeFile("\\emph{Text}", "chapter")],
      ["end.tex", nativeFile("End.", "end")],
    ]);
    const read = () => assembleLatexProject("main.tex", files);
    const original = read();
    expect(original.document.source).toContain("End.");
    // Draft edits keep the same disk revision.
    files.set("chapter.tex", nativeFile("\\verb|unfinished", "chapter", 1));
    expect(latexProjectOwners("main.tex", read())).toEqual(new Set(["main.tex"]));
    files.set("chapter.tex", nativeFile("\\emph{Text}", "chapter", 2));
    const restored = read();
    expect(restored).toEqual(original);
    const source = restored.document.source;
    const plan = planVisualProjectEdit(
      restored.document,
      { source, patches: [replacement(source, "Text", "Edit")] },
      files,
      "main.tex",
    );
    expect(plan.edits.get("chapter.tex")?.basedOnVersion).toBe(2);
  });

  it("opens chapters while a package named in a preamble input is still being asked for", () => {
    // The re-check's probe: a harmless local package loaded from a file the preamble reads.
    const all = {
      "main.tex": article("\\input{config}", "\\input{a}"),
      "config.tex": "\\usepackage{notes}\n",
      "notes.sty": "\\newtheorem{claim}{Claim}\n",
      "a.tex": "Chapter.\n",
    };
    // Asked for in turn, the package is still asked for once the chapter opens.
    const map = new Map([["main.tex", nativeFile(all["main.tex"], "main.tex")]]);
    let asked = assembleLatexProject("main.tex", map, {});
    expect(asked.document.missing).toEqual(["config.tex", "a.tex"]);
    map.set("config.tex", nativeFile(all["config.tex"], "config.tex"));
    map.set("a.tex", nativeFile(all["a.tex"], "a.tex"));
    asked = assembleLatexProject("main.tex", map, {});
    // The package may change \input: the chapter waits for it, and it is asked for.
    expect(asked.document.source).not.toContain("Chapter.");
    expect(asked.context.missing).toContain("notes.sty");
    // A chapter asked for while a package is too stays among the paths a session reads.
    const both = assembleLatexProject(
      "main.tex",
      new Map([["main.tex", nativeFile(article("\\usepackage{notes}", "\\input{a}"), "main.tex")]]),
    );
    expect(both.document.missing).toEqual(["a.tex"]);
    expect(both.document.paths).toContain("a.tex");
    // Found by asking, the document is the one given all at once.
    const found = discover(all);
    expect(followed(found)).toEqual(["config.tex", "a.tex"]);
    expect(found.document.source).toBe(upfront(all).document.source);
    expect(found.context.paths).toEqual(["notes.sty"]);
    expect(found.context.setupSource).toContain("\\newtheorem{claim}{Claim}");
    expect(latexProjectOwners("main.tex", found)).toEqual(
      new Set(["main.tex", "config.tex", "a.tex", "notes.sty"]),
    );
  });

  it("asks for what a plain reading asks for when a stray \\fi locks the includes", () => {
    const all = {
      "main.tex": article("", "\\input{a}\n\\input{b}"),
      "a.tex": "A.\n\\fi\n",
      "b.tex": "\\input{c}\n",
      "c.tex": "C.\n",
    };
    const found = discover(all);
    expect(followed(found)).toEqual([]);
    expect(found.document.paths.toSorted()).toEqual(upfront(all).document.paths.toSorted());
  });

  it("keeps every include in source when a project file changes an include command", () => {
    // The re-check's probes: a package loaded from a preamble input that replaces \input, the
    // same replacement in a package a file read by a package loads, one a setup macro hides,
    // and a file no document loads.
    for (const all of [
      {
        "main.tex": article("\\iftrue\\input{config}\\fi", "\\input{a}"),
        "config.tex": "\\usepackage{notes}\n",
        "notes.sty": "\\renewcommand{\\input}[1]{}\n",
      },
      {
        "main.tex": article("\\usepackage{notes}", "\\input{a}"),
        "notes.sty": "\\input{auxiliary}\n",
        "auxiliary.tex": "\\RequirePackage{extra}\n",
        "extra.sty": "\\renewcommand{\\input}[1]{}\n",
      },
      {
        "main.tex": article("\\usepackage{notes}", "\\input{a}"),
        "notes.sty": "\\newcommand{\\setup}{\\renewcommand{\\input}[1]{}}\\setup\n",
      },
    ] as Record<string, string>[]) {
      const project = discover({ ...all, "a.tex": "Chapter.\n" });
      expect(project.document.source).toContain("\\input{a}");
      expect(project.document.source).not.toContain("Chapter.");
      expect(latexProjectOwners("main.tex", project)).not.toContain("a.tex");
    }
  });

  it("opens the chapters beside a file TeX does not read (N4)", () => {
    // The re-check's probes: a file no document loads, and a class of the same name in a
    // directory TeX does not search.
    for (const extra of [
      { "unused/old.tex": "\\renewcommand{\\input}[1]{}\n" },
      { "classes/book.cls": "\\renewcommand{\\input}[1]{}\n" },
    ]) {
      const project = discover({
        "main.tex": article("", "\\input{a}").replace("{article}", "{book}"),
        "a.tex": "Chapter.\n",
        ...extra,
      });
      expect(followed(project)).toEqual(["a.tex"]);
    }
  });

  /** Whether the chapter after a package with `notes` opens, found as Visual asks for it. */
  const opens = (notes: string, extra: Record<string, string> = {}) =>
    followed(
      discover({
        "main.tex": article("\\usepackage{notes}", "\\input{a}"),
        "notes.sty": notes,
        "a.tex": "Chapter.\n",
        ...extra,
      }),
    ).includes("a.tex");

  it("reads a change to an include command wherever TeX reads it, and nothing else as one", () => {
    for (const changed of [
      "\\renewcommand{\\input}[1]{}",
      "\\newcommand{\\setup}{\\renewcommand*\\include[1]{}}",
      "\\iffalse\\def\\input#1{}\\fi",
      "\\let\\input\\relax",
      "\\makeatletter\\let\\@iinput\\@gobble",
      "\\csdef{subfile}#1{}",
      "\\RenewDocumentCommand{\\InputIfFileExists}{mmm}{}",
      "\\expandafter\\def\\csname input\\endcsname#1{}",
      "\\ExplSyntaxOn\\cs_set:Npn \\input #1 { }\\ExplSyntaxOff",
      "\\cs_gset_eq:NN \\input \\use_none:n",
      "\\cs_set_protected:Npn \\input #1{}",
      "\\cs_set:cpn {input} #1{}",
      "\\let\\replace\\renewcommand\\replace{\\input}[1]{}",
      "\\let\\replace=\\def\\let\\again\\replace\\again\\input#1{}",
      "\\robustify\\input",
      "\\xpretocmd{\\input}{a}{}{}",
      "\\patchcmd{\\import}{a}{b}{}{}",
      "\\AddToHook{cmd/include/before}{}",
      "\\AddToHook{file/before}{\\relax}",
    ])
      expect(opens(`${changed}\n`), changed).toBe(false);
    for (const plain of [
      "\\let\\oldinput\\input",
      "\\let\\replace\\renewcommand\\replace{\\inputfile}[1]{}",
      "\\verb|\\renewcommand{\\input}[1]{}|",
      "% \\renewcommand{\\input}[1]{}",
      "\\newcommand{\\inputfile}[1]{\\input{#1}}",
      "\\AddToHook{begindocument}{\\relax}",
    ])
      expect(opens(`${plain}\n`), plain).toBe(true);
  });

  it("follows a copied definer across just the files a project reads", () => {
    const notes = "\\RequirePackage{tools}\n\\replace{\\import}[1]{}\n";
    const alias = "\\let\\replace\\renewcommand\n";
    expect(opens(notes, { "tools.sty": alias })).toBe(false);
    expect(opens(notes, { "unrelated.sty": alias })).toBe(true);
    expect(opens(notes, { "tools.sty": "%" + alias })).toBe(true);
    expect(
      opens("\\RequirePackage{tools}\n\\verb|\\replace{\\import}[1]{}|", { "tools.sty": alias }),
    ).toBe(true);
  });

  it("reads a package's inputs, whatever their names, in TeX's order (N2, N5)", () => {
    // A file a package inputs is read where it stands, `.dtx` as much as `.tex`.
    expect(opens("\\input{defs.dtx}\n", { "defs.dtx": "\\renewcommand{\\input}[1]{}\n" })).toBe(
      false,
    );
    expect(opens("\\input{defs.dtx}\n", { "defs.dtx": "\\newcommand{\\note}{N}\n" })).toBe(true);
    // A later change to a declared environment, read or only maybe read, withholds its title.
    const title = (preamble: string, extra: Record<string, string>) => {
      const project = discover({
        "main.tex": article(
          `\\newtheorem{fact}{Fact}\n${preamble}`,
          "\\begin{fact}Body.\\end{fact}",
        ),
        ...extra,
      });
      return latexEnvironmentDeclarations(project.context.setupSource).environments.get("fact")
        ?.title;
    };
    expect(title("", {})).toBe("Fact");
    expect(
      title("\\usepackage{notes}", {
        "notes.sty": "\\input{thm}\n",
        "thm.tex": "\\renewenvironment{fact}{}{}\n",
      }),
    ).not.toBe("Fact");
    expect(
      title("\\iftrue\\RequirePackage{defs}\\fi", {
        "defs.sty": "\\renewenvironment{fact}{}{}\n",
      }),
    ).not.toBe("Fact");
  });

  it.each([
    ['\\input{"defs.dtx"}', "defs.dtx"],
    ["\\newcommand{\\runsetup}{\\input defs.dtx }\\runsetup", "defs.dtx"],
    ["\\RequirePackageWithOptions{defs}", "defs.sty"],
    ["\\LoadClassWithOptions{base}", "base.cls"],
    ["\\input{de% ignored\n  fs.dtx}", "defs.dtx"],
    ["\\RequirePackage{de% ignored\n  fs}", "defs.sty"],
  ])("checks the dependency of %s before granting chapter edits (N2)", (load, path) => {
    const local = path.endsWith(".cls");
    const all = {
      "main.tex": article(local ? "" : "\\usepackage{notes}", "\\input{c}").replace(
        "{article}",
        local ? "{local}" : "{article}",
      ),
      [local ? "local.cls" : "notes.sty"]: load,
      [path]: "\\renewcommand{\\input}[1]{}",
      "de fs.dtx": "\\renewcommand{\\input}[1]{}",
      "de fs.sty": "\\renewcommand{\\input}[1]{}",
      "c.tex": "Chapter.\n",
    };
    const blocked = discover(all);
    expect(blocked.context.paths).toContain(path);
    expect(latexProjectOwners("main.tex", blocked)).not.toContain("c.tex");
    const harmless = { ...all, [path]: "\\relax" };
    const opened = discover(harmless);
    expect(followed(opened)).toEqual(["c.tex"]);
    expect(opened.document.source).toBe(upfront(harmless).document.source);
    expect(latexProjectOwners("main.tex", opened)).toContain("c.tex");
    const source = opened.document.source;
    const plan = planVisualProjectEdit(
      opened.document,
      { source, patches: [replacement(source, "Chapter", "Edited")] },
      new Map(Object.entries(harmless).map(([name, text]) => [name, nativeFile(text, name)])),
      "main.tex",
    );
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["c.tex"]);
  });

  it.each([
    "\\newcommand{\\tmp}{ok}{\\input{\\dynamic}}",
    "\\def\\dynamic{defs.dtx}\\input{\\dynamic}",
  ])("withholds later ownership and setup claims after %s (N2)", (load) => {
    const project = discover({
      "main.tex": article("\\usepackage{notes}\\newtheorem{fact}{Bogus}", "\\input{c}"),
      "notes.sty": load + "\\RequirePackage{unused}",
      "defs.dtx":
        "\\renewcommand{\\RequirePackage}[1]{}\\AtBeginDocument{\\renewenvironment{fact}{}{}}",
      "unused.sty": "\\newtheorem{other}{Bogus}",
      "c.tex": "Chapter.\n",
    });
    expect(project.context.uncertain).toBe(true);
    expect(project.context.paths).toContain("unused.sty");
    expect(latexProjectOwners("main.tex", project)).toEqual(new Set(["main.tex", "notes.sty"]));
    const declarations = latexEnvironmentDeclarations(project.context.setupSource).environments;
    expect(declarations.has("fact")).toBe(false);
    expect(declarations.has("other")).toBe(false);
  });

  it("resolves a standing directory in a subfile's inherited package inputs (N2)", () => {
    const root = "content/part/chapter/section.tex";
    const open = (definition: string, style = "\\relax") =>
      discover(
        {
          [root]:
            "\\documentclass[../../../include/open-logic-section]{subfiles}\n\\begin{document}Words.\\end{document}",
          "include/open-logic-section.tex": article(
            definition +
              "\n\\input{\\olpath/sty/open-logic.sty}\n\\input{\\olpath/sty/open-logic-debug.sty}",
            "",
          ),
          "sty/open-logic.sty": style,
          "sty/open-logic-debug.sty": "\\relax",
        },
        root,
      ).context;
    const definition = "\\newcommand*{\\olpath}{../../..}";
    const context = open(definition);
    expect(context.uncertain).toBe(false);
    expect(context.setupSource).not.toContain("\\let\\olpath\\relax");
    expect(context.paths).toEqual([
      "include/open-logic-section.tex",
      "sty/open-logic.sty",
      "sty/open-logic-debug.sty",
    ]);
    expect(context.owned).toEqual([]);
    expect(open(definition, "\\let\\olpath\\other").uncertain).toBe(true);
    for (const dynamic of [
      "\\newcommand{\\olpath}[1]{../../..}",
      "\\newcommand{\\olpath}{\\dir}",
      "{" + definition + "}",
      "\\ifdraft" + definition + "\\fi",
      definition + "\\let\\olpath\\other",
      "\\newcommand{\\olpath}{../../../..}",
    ])
      expect(open(dynamic).uncertain, dynamic).toBe(true);
  });

  it("withholds a directory load when two search directories contain the named class", () => {
    const all = {
      "chapter/section.tex":
        "\\documentclass[../include/main]{subfiles}\n\\begin{document}Words.\\end{document}",
      "include/main.tex": article("\\def\\styles{common}\\input{\\styles/local.cls}", ""),
      "chapter/common/local.cls": "\\relax",
    };
    const only = discover(all, "chapter/section.tex").context;
    expect(only.uncertain).toBe(false);
    expect(only.paths).toContain("chapter/common/local.cls");
    expect(
      discover({ ...all, "include/common/local.cls": "\\relax" }, "chapter/section.tex").context
        .uncertain,
    ).toBe(true);
  });

  it("replays each input in order, loads a package once and stops recursive inputs (N5)", () => {
    const read = (load: string, path: string, definitions = "\\def\\claimname{Right}") =>
      discover({
        "main.tex": article("\\usepackage{notes}", "\\begin{fact}Body.\\end{fact}"),
        "notes.sty":
          load + "\\newtheorem{fact}{\\claimname}\\renewcommand{\\claimname}{Bogus}" + load,
        [path]: definitions,
      }).context;
    const input = read("\\input{defs}", "defs.tex");
    expect(input.paths).toEqual(["notes.sty", "defs.tex"]);
    expect(latexEnvironmentDeclarations(input.setupSource).environments.get("fact")?.title).toBe(
      "Right",
    );
    const once = read("\\RequirePackage{defs}", "defs.sty");
    expect(latexEnvironmentDeclarations(once.setupSource).environments.get("fact")?.title).toBe(
      "Bogus",
    );
    const cycle = read("\\input{defs}", "defs.tex", "\\input{defs}");
    expect(cycle.uncertain).toBe(true);
    expect(cycle.paths).toEqual(["notes.sty", "defs.tex"]);
  });

  it("holds the file named by a kernel hook and follows an ordinary neighbor (N1)", () => {
    for (const hook of [
      "file/c.tex/before",
      "include/c/before",
      "include/c/end",
      "file/c.tex/after",
    ]) {
      const project = discover({
        "main.tex": article("\\usepackage{notes}", "\\input{a}\n\\include{c}"),
        "notes.sty": "\\AddToHook{" + hook + "}{}",
        "a.tex": "A.\n",
        "c.tex": "C.\n",
      });
      expect(followed(project), hook).toEqual(["a.tex"]);
      expect(project.document.source).toContain("\\include{c}");
    }
  });

  it.each([
    ["base.sty", "other.sty", "\\RequirePackage{base}"],
    ["a.tex", "b.tex", ""],
  ])(
    "checks a substitution for %s without granting ownership of either file (N1)",
    (original, replacement, load) => {
      const all = {
        "main.tex": article("\\usepackage{notes}", (load ? "" : "\\input{a}\n") + "\\input{c}"),
        "notes.sty":
          "\\makeatletter\\declare@file@substitution{" + original + "}{" + replacement + "}" + load,
        [original]: "\\newtheorem{fact}{Wrong}",
        "c.tex": "C.\n",
      };
      const safe = discover({ ...all, [replacement]: "\\relax" });
      expect(safe.context.paths).toContain(replacement);
      expect(followed(safe)).toEqual(["c.tex"]);
      if (!load) expect(safe.document.source).toContain("\\input{a}");
      expect(latexProjectOwners("main.tex", safe)).toEqual(
        new Set(["main.tex", "notes.sty", "c.tex"]),
      );
      expect(safe.context.setupSource).not.toContain("Wrong");
      for (const extra of [{ [replacement]: "\\renewcommand{\\input}[1]{}" }, {}]) {
        const blocked = discover({ ...all, ...extra });
        expect(followed(blocked)).toEqual([]);
        expect(latexProjectOwners("main.tex", blocked)).toEqual(new Set(["main.tex", "notes.sty"]));
      }
    },
  );

  it("names every load the reading runs: an unknown name leaves what follows unproved", () => {
    // Rule 2: a load at a file's own level, in a condition or a group, must be named.
    for (const notes of [
      "\\input{\\setupfile}\n",
      "\\usepackage{\\extra}\n",
      "\\ifx\\a\\b\\input{\\setupfile}\\fi\n",
      '\\@@input"\\AsyFile.tex"\\relax\n',
      "\\input\\setupfile\n",
    ])
      expect(opens(notes), notes).toBe(false);
    // `\jobname` is the root's name: the file is read when there, and nothing when not.
    for (const notes of [
      "\\input{\\jobname.pyg}\n",
      "\\InputIfFileExists{\\jobname.pre}{}{}\n",
      "\\input\\jobname.aux\\relax\n",
    ]) {
      expect(opens(notes), notes).toBe(true);
      expect(
        opens(notes, {
          "main.pyg": "\\renewcommand{\\input}[1]{}\n",
          "main.pre": "\\renewcommand{\\input}[1]{}\n",
          "main.aux": "\\renewcommand{\\input}[1]{}\n",
        }),
        notes,
      ).toBe(false);
    }
    // A command's name as characters is not a load.
    expect(opens("\\typeout{\\string\\usepackage\\space or \\string\\input}\n")).toBe(true);
    expect(opens("\\def\\why{\\string\\usepackage\\ statement}\n")).toBe(true);
  });

  it("runs no definition: a load in a body named when it is called adds nothing", () => {
    // Rule 3: a name from a parameter or a macro, in every kind of definition.
    for (const notes of [
      "\\newcommand{\\chapterfile}[1]{\\input{#1}}\n",
      "\\newcommand{\\chapterfile}{\\input{\\file}}\n",
      "\\def\\chapterfile#1{\\input{#1}}\n",
      "\\def\\chapterfile{\\input\\file}\n",
      "\\providecommand\\chapterfile[2]{\\input{#2}}\n",
      "\\NewDocumentCommand{\\chapterfile}{m}{\\input{\\file}}\n",
      "\\ExplSyntaxOn\\cs_set:Npn \\chapterfile #1 { \\input{\\l_file_tl} }\\ExplSyntaxOff\n",
      "\\newcommand{\\chapterfile}{\\noexpand\\input{\\file}}\n",
      "\\newcommand{\\chapterfile}[1]{\\protect\\input{#1}}\n",
    ])
      expect(opens(notes), notes).toBe(true);
    // A literal name in a body is a file TeX may read: what it changes still counts.
    const literal = "\\newcommand{\\setup}{\\input{defs}}\n";
    expect(opens(literal, { "defs.tex": "\\newcommand{\\note}{N}\n" })).toBe(true);
    expect(opens(literal, { "defs.tex": "\\renewcommand{\\input}[1]{}\n" })).toBe(false);
  });

  it("opens the chapters of the corpus shapes that ship a package they load", () => {
    // Reduced from four real projects: a journal class, natbib, an Asymptote patch and minted,
    // each read where it is loaded.
    for (const [loaded, notes] of [
      [
        "\\documentclass{journal}",
        "\\def\\@tempa{I cannot continue. Remove the \\string\\usepackage\\ statement.}\n\\def\\readaux{\\input\\jobname.aux\\relax}\n\\def\\@readfile#1{\\@input{\\jobname.#1}}\n\\if@filesw\\InputIfFileExists{\\jobname.rty}{}{}\\fi\n",
      ],
      [
        "\\documentclass{article}\\usepackage{natbib}",
        "\\providecommand\\bibAnnoteFile[2]{\\IfFileExists{#2}{\\bibAnnote{#1}{#2}{\\input{#2}}}{}}\n",
      ],
      [
        "\\documentclass{article}\\usepackage{patch-asy}",
        '\\InputIfFileExists{\\jobname.pre}{}{}\n\\newcommand\\ASYinput{\\@@input"\\AsyFile.tex"\\relax}\n\\def\\ASYread#1{\\expandafter\\@tempa\\@@input ##2\\relax}\n',
      ],
      [
        "\\documentclass{article}\\usepackage{minted}",
        "\\newcommand{\\minted@pygmentize}[2][\\jobname.pyg]{\\input{\\jobname.out.pyg}\\input{\\jobname.pyg}}\n",
      ],
    ] as const) {
      const file = /\{([^{}]+)\}$/u.exec(loaded)![1]!;
      const project = discover({
        "main.tex": `${loaded}\n\\begin{document}\n\\input{a}\n\\end{document}\n`,
        [`${file}.${loaded.endsWith("{journal}") ? "cls" : "sty"}`]: notes,
        "a.tex": "Chapter.\n",
      });
      expect(followed(project), file).toEqual(["a.tex"]);
    }
  });

  it("opens the chapters of a book whose preamble defines a command that imports a figure", () => {
    // Reduced from a real book: a definition's body includes a file named by its argument.
    const book = (preamble: string, extra: Record<string, string> = {}) =>
      discover({
        "main.tex": article(preamble, "\\input{a}"),
        "a.tex": "\\begin{enumerate}\\item One.\\end{enumerate}\n",
        ...extra,
      });
    const project = book(
      "\\usepackage{import}\n\\newcommand{\\myincludepdft}[2]{\\subimport*{figures/}{#1.pdf_t}}",
    );
    expect(followed(project)).toEqual(["a.tex"]);
    // A literal name there is a file TeX may read, checked as one.
    const literal = "\\newcommand{\\setup}{\\input{defs}}";
    expect(followed(book(literal, { "defs.tex": "Defs.\n" }))).toEqual(["a.tex"]);
    expect(followed(book(literal, { "defs.tex": "\\renewcommand{\\input}[1]{}\n" }))).toEqual([]);
  });
});

describe("what follows a command, read however far it reaches", () => {
  const comment = `%${"x".repeat(5000)}\n`;

  it("carries a package's flag and a changed name past a long comment into the setup", () => {
    // The re-check's probe (N6): the M4 flag moved into a package, after 343 letters.
    const root =
      "\\documentclass{article}\n\\usepackage{notes}\n\\newcommand{\\claimname}{TrueName}\n\\newtheorem{fact}{\\claimname}\n\\ifblank{}\\renewcommand{\\claimname}{Bogus}\\fi\n\\begin{document}\n\\begin{fact}Start.\\end{fact}\n\\end{document}\n";
    const setup = (notes: string) =>
      assembleLatexProject(
        "main.tex",
        new Map([
          ["main.tex", nativeFile(root, "main.tex")],
          ["notes.sty", nativeFile(notes, "notes.sty")],
        ]),
      ).context.setupSource;
    const flagged = setup(`\\newif%${"x".repeat(343)}\n\\ifblank\n`);
    expect(latexEnvironmentDeclarations(flagged).environments.get("fact")?.title).not.toBe("Bogus");
    // A package's change to a statement it declared counts past the same comment.
    expect(
      setup(`\\newtheorem{claim}{Claim}\n\\renewenvironment${comment}{claim}{A}{B}\n`),
    ).toContain("{claim}{A}{B}");
  });

  it("reads an include's name and the document's end past a long comment", () => {
    const files = new Map([
      [
        "main.tex",
        nativeFile(
          `\\documentclass{article}\n\\begin{document}\n\\input${comment}{a}\n\\end${comment}{document}\n\\input{b}\n`,
          "main.tex",
        ),
      ],
      ["a.tex", nativeFile("Chapter.\n", "a.tex")],
      ["b.tex", nativeFile("After the end.\n", "b.tex")],
    ]);
    const assembled = assembleVisualProject("main.tex", files);
    expect(assembled.source).toContain("Chapter.");
    expect(assembled.source).not.toContain("After the end.");
  });
});
