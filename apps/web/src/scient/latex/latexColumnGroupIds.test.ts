import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { assembleVisualProject, planVisualProjectEdit } from "./latexProjectVisual";
import {
  applyLatexVisualDocumentChange,
  projectLatexVisualDocument,
  serializeLatexVisualBlock,
} from "./latexVisualDocument";
import { crlf, expectReversible, walk } from "./latexVisualDocument.testkit";

// A column group holds the document's blocks with the document's source IDs. Its body is written
// from a reading of its own; that reading must name each block as the group does.
const LF_TABLE = [
  "\\begin{table}",
  "\\caption{Values}",
  "\\label{tab:a}",
  "\\begin{tabular}{ll}",
  "Alpha & 1 \\\\",
  "Beta & 2 \\\\",
  "\\end{tabular}",
  "\\end{table}",
].join("\n");
const pars = "\\par\n\n\\par\n\n\\par";
const body = `Away.\n\n\\clearpage\n\nFirst.\n\n${pars}\n\n@TABLE@\n\nSee Table~\\ref{tab:a}.\n\nLast.`;
/** One column or two; CRLF throughout, LF throughout, or a CRLF file holding the LF table. */
const document = (columns: boolean, eol: "lf" | "crlf" | "mixed", text = body) => {
  const source = `\\documentclass${columns ? "[twocolumn]" : ""}{article}\n\\begin{document}\n${text}\n\\end{document}\n`;
  const lines = eol === "lf" ? source : crlf(source);
  return lines.replace("@TABLE@", eol === "crlf" ? crlf(LF_TABLE) : LF_TABLE);
};
const twoColumns = (source: string) => source.replace("{article}", "[twocolumn]{article}");

const first = (content: JSONContent, test: (node: JSONContent) => boolean) =>
  walk(content).find(test)!;
const holder = (content: JSONContent, test: (node: JSONContent) => boolean) => {
  const list = walk(content).find((node) => node.content?.some(test))!.content!;
  return { list, at: list.findIndex(test) };
};
const paragraph = (text: string) => (node: JSONContent) =>
  node.type === "paragraph" && node.content?.[0]?.text === text;
const isTable = (node: JSONContent) => node.attrs?.kind === "table";
const pasted = () => {
  const source = `\\documentclass{article}\n\\begin{document}\n${LF_TABLE.replace("Alpha", "Zeta").replace("tab:a", "tab:z")}\n\\end{document}\n`;
  return structuredClone(projectLatexVisualDocument(source).content.content![0]!);
};
const edits: Record<string, (content: JSONContent) => void> = {
  "type before the \\par": (content) =>
    void (first(content, paragraph("First."))!.content![0]!.text = "First!."),
  "type after the \\par": (content) =>
    void (first(content, paragraph("Last."))!.content![0]!.text = "Last!."),
  "split before the \\par": (content) => {
    const { list, at } = holder(content, paragraph("First."));
    const node = list[at]!;
    list.splice(
      at,
      1,
      { ...node, content: [{ type: "text", text: "Fir" }] },
      { ...node, content: [{ type: "text", text: "st." }] },
    );
  },
  "type in a table cell": (content) => {
    const table = first(content, isTable);
    table.attrs = {
      ...table.attrs,
      rows: (table.attrs!.rows as string[][]).map((row) =>
        row.map((cell) => (cell === "Alpha" ? "AlphaЖ" : cell)),
      ),
    };
  },
  "type in a caption": (content) => {
    const table = first(content, isTable);
    table.attrs = { ...table.attrs, caption: "ValuesЖ" };
  },
  "replace the table by a pasted one": (content) => {
    const { list, at } = holder(content, isTable);
    list[at] = pasted();
  },
  "append a copy of the table": (content) => {
    const { list, at } = holder(content, isTable);
    list.splice(at + 1, 0, {
      ...structuredClone(list[at]!),
      attrs: { ...list[at]!.attrs, label: "" },
    });
  },
};
const REPLACE = "replace the table by a pasted one";
/** The saved source, checked to be its patches and their inverse; `undo` also checks Undo. */
const save = (source: string, edit: (content: JSONContent) => void, undo = true) => {
  const projection = projectLatexVisualDocument(source);
  const next = structuredClone(projection.content);
  edit(next);
  const change = applyLatexVisualDocumentChange(source, projection, next);
  if (!change) return null;
  expectReversible(source, change);
  // Undo: the saved document given back what it showed before writes the bytes it had.
  if (undo)
    expect(
      applyLatexVisualDocumentChange(change.source, change.projection, projection.content)?.source,
    ).toBe(source);
  return change.source;
};

describe("a column group's blocks keep their identity when its body is written", () => {
  it.each(Object.keys(edits))("%s writes what one column writes", (name) => {
    for (const eol of ["lf", "crlf", "mixed"] as const) {
      // Undoing a pasted table gives the original table back as a new one, written with the
      // file's line endings, in one column as in two: a known limit, not this test's subject.
      const undo = !(name === REPLACE && eol === "mixed");
      const one = save(document(false, eol), edits[name]!, undo);
      // Every edit here is accepted in one column: the group must write it the same way.
      expect(one, `${name} ${eol}`).not.toBeNull();
      expect(one).toContain(pars.replaceAll("\n", eol === "lf" ? "\n" : "\r\n"));
      expect(save(document(true, eol), edits[name]!, undo), `${name} ${eol}`).toBe(
        twoColumns(one!),
      );
    }
  });

  it("keeps the table's own line endings", () => {
    const source = document(true, "mixed");
    expect(save(source, edits["type in a table cell"]!)).toBe(source.replace("Alpha", "AlphaЖ"));
  });

  // Passes before the fix too: a pasted table, or a copy, is new and is written as the file writes.
  it("gives a pasted table, and a copy, the file's line endings", () => {
    const source = document(true, "mixed", body.replace(`${pars}\n\n`, ""));
    for (const name of [REPLACE, "append a copy of the table"]) {
      const written = save(source, edits[name]!, name !== REPLACE);
      expect(written, name).not.toBeNull();
      if (!written) continue;
      const at = written.indexOf(
        "\\begin{table}",
        name.startsWith("append") ? source.indexOf("\\end{table}") : 0,
      );
      const table = written.slice(at, written.indexOf("\\end{table}", at));
      expect(
        table
          .split("\n")
          .slice(0, -1)
          .every((line) => line.endsWith("\r")),
        name,
      ).toBe(true);
      if (name.startsWith("append")) expect(written.slice(0, at)).toContain(LF_TABLE);
    }
  });

  it("copies a group after a page break with its authored \\par", () => {
    for (const source of [document(true, "lf"), document(true, "crlf")]) {
      const group = projectLatexVisualDocument(source).content.content!.findLast(
        (node) => node.attrs?.layout?.kind === "sourceColumns",
      )!;
      expect(serializeLatexVisualBlock(group)).toBe(group.attrs!.raw);
    }
  });

  it("routes a cell edit to an LF table file included in a CRLF root", () => {
    const file = (contents: string, id: string) => ({
      contents,
      truncated: false,
      revision: id,
      owner: { documentId: id, editVersion: 0 },
    });
    const files = new Map([
      ["main.tex", file(document(true, "crlf").replace(crlf(LF_TABLE), "\\input{table}"), "main")],
      ["table.tex", file(`${LF_TABLE}\n`, "table")],
    ]);
    const project = assembleVisualProject("main.tex", files, {
      absent: { has: (path) => !files.has(path) },
    });
    const projection = projectLatexVisualDocument(project.source);
    const next = structuredClone(projection.content);
    edits["type in a table cell"]!(next);
    const change = applyLatexVisualDocumentChange(project.source, projection, next);
    const plan = planVisualProjectEdit(project, change!.edit, files, "main.tex");
    expect(plan.error).toBeNull();
    expect([...plan.edits.keys()]).toEqual(["table.tex"]);
    const written = [...plan.edits.get("table.tex")!.patches]
      .toSorted((a, b) => b.start - a.start)
      .reduce(
        (text, { start, end, replacement }) => text.slice(0, start) + replacement + text.slice(end),
        `${LF_TABLE}\n`,
      );
    expect(written).toBe(`${LF_TABLE.replace("Alpha", "AlphaЖ")}\n`);
  });
});
