import { render as _fixtureRender } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Editor, JSONContent } from "@tiptap/core";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

const mocks = vi.hoisted(() => ({ readScientSources: vi.fn() }));

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
vi.mock("../sources/client", () => ({ readScientSources: mocks.readScientSources }));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { readStartupRecovery, readStoredRecovery } from "./visualRecovery";
import { clearTypingDraft, retainTypingDraft } from "./visualTyping";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

// A retained typing draft names none of its blocks. Reopened, a block it inserted must never
// shift an authored `\par` onto a paragraph, where the writer drops it as emptied.
const KEY = "browser-recovered-paragraphs";
const environmentId = EnvironmentId.make("latex-recovered-paragraphs");
const doc = (body: string, options = "") =>
  `\\documentclass${options}{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const STACK = "A.\n\n\\par\n\n\\par\n\nB.";
const CASES = {
  document: [doc(STACK), doc(`New.\n\n${STACK}`)],
  quote: [
    doc(`Top.\n\n\\begin{quote}\n${STACK}\n\\end{quote}`),
    doc(`Top.\n\n\\begin{quote}\nNew.\n\n${STACK}\n\\end{quote}`),
  ],
  // A two-column group holding a list item: the alignment reaches nested containers.
  "column group › item": [
    doc(`\\clearpage\n\nX.\n\n\\begin{itemize}\n\\item ${STACK}\n\\end{itemize}`, "[twocolumn]"),
    doc(
      `\\clearpage\n\nX.\n\n\\begin{itemize}\n\\item New.\n\n${STACK}\n\\end{itemize}`,
      "[twocolumn]",
    ),
  ],
  // No paragraph command: reinstalled and written as before.
  "plain paragraphs": [doc("A.\n\nB.\n\nC."), doc("New.\n\nA.\n\nB.\n\nC.")],
} as const;

let published: string[] = [];
let mounted: Editor | null = null;

function Harness({ initial }: { initial: string }) {
  const [source, setSource] = useState(initial);
  const owner = useLatexVisualTestOwner(source);
  return (
    <LatexVisualEditor
      sourceSnapshot={owner.snapshot}
      draftKey={KEY}
      fileRevision="r1"
      source={source}
      disabled={false}
      environmentId={environmentId}
      cwd="/project"
      singleFileDocument
      onEditingChange={() => {}}
      onOpenSource={() => {}}
      onEdit={(request) => {
        const result = owner.edit(request);
        if (result.accepted) {
          published.push(result.snapshot.source);
          setSource(result.snapshot.source);
        }
        return result;
      }}
    />
  );
}

async function open(stack: AsyncDisposableStack, source: string) {
  published = [];
  const container = document.createElement("div");
  Object.assign(container.style, { width: "1000px", height: "800px" });
  document.body.append(container);
  stack.defer(() => container.remove());
  const view = stack.use(
    await _fixtureRender(<Harness initial={source} />, { container, router: false }),
  );
  await expect.poll(() => container.querySelector<HTMLElement>(".tiptap")).toBeTruthy();
  mounted = (container.querySelector(".tiptap") as unknown as { editor: Editor }).editor;
  return view;
}

function clear() {
  clearTypingDraft(KEY);
  clearVisualDraft(KEY);
  localStorage.clear();
}

/** The paragraph "New." typed above the stacked `\par`, as the editor's own document holds it. */
async function retainInsertedParagraph(source: string) {
  await using stack = new AsyncDisposableStack();
  clear();
  await open(stack, source);
  const json = mounted!.getJSON();
  const holder = (node: JSONContent): JSONContent | undefined =>
    node.content?.some((child) => child.content?.[0]?.text === "A.")
      ? node
      : node.content?.map(holder).find(Boolean);
  holder(json)!.content!.unshift({ type: "paragraph", content: [{ type: "text", text: "New." }] });
  const draft = mounted!.schema.nodeFromJSON(json);
  await stack.disposeAsync();
  clear();
  expect(retainTypingDraft(KEY, source, draft)).not.toBeNull();
}

describe.each(Object.entries(CASES))("a retained draft in %s", (_where, [source, expected]) => {
  mocks.readScientSources.mockResolvedValue({
    projectState: "initialized",
    issues: [],
    recordDiagnostics: [],
    activeOperation: null,
    records: [],
  });

  it("is written back exactly when reopened over its own source", async () => {
    await page.viewport(1200, 900);
    await retainInsertedParagraph(source);
    await using stack = new AsyncDisposableStack();
    stack.defer(clear);
    await open(stack, source);
    // Put back and written, or offered exactly: never written short.
    await expect
      .poll(() => published.at(-1) ?? readStoredRecovery(KEY)?.source ?? null, { timeout: 5_000 })
      .toBe(expected);
    expect(published.every((written) => written === expected)).toBe(true);
    // Not put back: offered in the recovery line, its draft kept.
    if (!published.length)
      await expect
        .poll(() => document.querySelector(".scient-latex-visual-recovery-message")?.textContent)
        .toBe("Unsaved changes");
    if (_where === "plain paragraphs") expect(published).toEqual([expected]);
  });

  it("is offered exactly when the file changed since", async () => {
    await page.viewport(1200, 900);
    await retainInsertedParagraph(source);
    await using stack = new AsyncDisposableStack();
    stack.defer(clear);
    await open(stack, `${source}% edited elsewhere\n`);
    await expect.poll(() => readStoredRecovery(KEY)?.source ?? null).toBe(expected);
    expect(published).toEqual([]);
  });
});

describe("a retained draft parked over a changed file", () => {
  const ITEM = (body: string) =>
    doc(`Top.\n\n\\begin{itemize}\n\\item ${body}\n\\item D.\n\\end{itemize}`);
  const QUOTE = (body: string) => doc(`Top.\n\n\\begin{quote}\n${body}\n\\end{quote}`);
  const BODY = `${STACK}\n\nC.`;
  const paragraph = (text: string): JSONContent => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  /** Stores a draft as typing does (no source ids), edits the blocks holding "A.", parks it. */
  function park(source: string, edit: (blocks: JSONContent[]) => void, eol = "\n") {
    clear();
    source = source.replaceAll("\n", eol);
    const content = JSON.parse(
      JSON.stringify(projectLatexVisualDocument(source).content, (key, value) => {
        if (key !== "attrs" || !value || typeof value !== "object") return value;
        const { sourceId: _id, sourceMeta: _meta, ...rest } = value as Record<string, unknown>;
        return rest;
      }),
    ) as JSONContent;
    const holder = (node: JSONContent): JSONContent | undefined =>
      node.content?.some((child) => child.content?.[0]?.text === "A.")
        ? node
        : node.content?.map(holder).find(Boolean);
    edit(holder(content)!.content!);
    localStorage.setItem(
      `scient:latex-visual-draft:typing:${KEY}`,
      JSON.stringify({ baseSource: source, content }),
    );
    return readStartupRecovery(KEY, { source: `${source}% edited elsewhere${eol}` }).recovery;
  }
  const emptied = (text: string) => (blocks: JSONContent[]) => {
    const at = blocks.findIndex((block) => block.content?.[0]?.text === text);
    blocks[at] = { type: "paragraph" };
  };

  it("pairs blocks by content, never by a stored id, at every depth and line ending", () => {
    using _cleanup = { [Symbol.dispose]: clear };
    for (const eol of ["\n", "\r\n"]) {
      const insert = (blocks: JSONContent[]) => void blocks.unshift(paragraph("New."));
      expect(park(QUOTE(BODY), insert, eol)?.source).toBe(
        QUOTE(`New.\n\n${BODY}`).replaceAll("\n", eol),
      );
      // Emptied C and an insert: C goes, both \par stay.
      expect(
        park(ITEM(BODY), (blocks) => (emptied("C.")(blocks), insert(blocks)), eol)?.source,
      ).toBe(ITEM(`New.\n\n${STACK}`).replaceAll("\n", eol));
      // A forged id names B for the new paragraph and C for a \par: ignored.
      const forged = (blocks: JSONContent[]) => {
        insert(blocks);
        blocks[0]!.attrs = { sourceId: "latex-block-3" };
        blocks[2]!.attrs = { sourceId: "latex-block-4" };
      };
      expect(park(ITEM(BODY), forged, eol)?.source).toBe(
        ITEM(`New.\n\n${BODY}`).replaceAll("\n", eol),
      );
    }
  });

  it("keeps authored breaks and their comments as nearby text moves", () => {
    using _cleanup = { [Symbol.dispose]: clear };
    const breaks = "\\par\n\n\\par % note";
    const source = ITEM(`A.\n\n${breaks}\n\nB.\n\nC.`);
    for (const end of ["\n", "\r\n"]) {
      const check = (edit: (blocks: JSONContent[]) => void, body: string) =>
        expect(park(source, edit, end)?.source).toBe(ITEM(body).replaceAll("\n", end));
      check((blocks) => {
        blocks[3] = paragraph("B2.");
        blocks.unshift(paragraph("New."));
      }, `New.\n\nA.\n\n${breaks}\n\nB2.\n\nC.`);
      for (const note of ["", " % note"]) {
        const pair = `\\par\n\n\\par${note}`;
        const moved = park(
          ITEM(`A.\n\n${pair}\n\nB.\n\nC.`),
          (blocks) => {
            blocks.shift();
            blocks.push(paragraph("New."));
          },
          end,
        );
        expect(moved?.source).toBe(ITEM(`${pair}\n\nB.\n\nC.\n\nNew.`).replaceAll("\n", end));
      }
      check((blocks) => {
        blocks[0] = paragraph("A.B.");
        blocks.splice(3, 1);
      }, `A.B.\n\n${breaks}\n\nC.`);
    }
  });

  it("keeps the draft when equally good matches write different bytes", () => {
    using _cleanup = { [Symbol.dispose]: clear };
    for (const index of [1, 2]) {
      const remove = (blocks: JSONContent[]) => void blocks.splice(index, 1);
      // Either deletion gives the same draft. Only one would detach the comment.
      expect(park(ITEM(`A.\n\n\\par\n\n\\par % note\n\nB.`), remove)).toMatchObject({
        origin: "typing",
        source: null,
        text: "Top.\n\nA.\nB.\nD.",
      });
      expect(park(ITEM(STACK), remove)?.source).toBe(ITEM("A.\n\n\\par\n\nB."));
    }
    // A quote's writer would drop a \par here: the draft stays, readable, with its snapshot.
    const kept = park(
      QUOTE(BODY),
      (blocks) => (emptied("B.")(blocks), blocks.unshift(paragraph("New."))),
    );
    expect(kept).toMatchObject({ origin: "typing", source: null, text: "Top.\n\nNew.\nA.\nC." });
    const parked = localStorage.getItem(`scient:latex-visual-draft:recovered:${KEY}`);
    expect(JSON.parse(parked!)[0].snapshot).toContain("New.");
  });
});
