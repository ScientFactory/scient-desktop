import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

// A letter class letter draws as the class prints it: sender, date and recipient above, its
// opening, body, closing with the signature, and its notes; each line edits only its own text.

const preamble = String.raw`\documentclass[11pt]{letter}
\signature{Dr.\ Yara Haddad\\Associate Professor}
\address{Department of Chemistry\\12 College Road}`;
const document = (body: string, head = preamble) =>
  `${head}\n\\begin{document}\n${body}\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\r?\n/gu, "\r\n");

function nodes(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(nodes)];
}
const all = (source: string) => projectLatexVisualDocument(source).content.content!.flatMap(nodes);
const line = (doc: JSONContent | JSONContent[], name: string) =>
  (Array.isArray(doc) ? doc : nodes(doc)).find(
    (node) => node.attrs?.kind === "documentCommand" && node.attrs.environment === name,
  )!;

function edit(source: string, action: (doc: JSONContent) => void) {
  const projection = projectLatexVisualDocument(source);
  const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
  expect(applyLatexVisualDocumentChange(source, projection, structuredClone(doc))?.source).toBe(
    source,
  );
  action(doc);
  const change = applyLatexVisualDocumentChange(source, projection, doc);
  if (change) expect(applyDocumentSourcePatches(source, change.edit.patches)).toBe(change.source);
  return change?.source ?? null;
}

const setLine = (name: string, body: string) => (doc: JSONContent) => {
  line(doc, name).attrs!.body = body;
};

function bothEndings(body: string, run: (body: string) => void) {
  run(body);
  run(crlf(body));
}

const letter = String.raw`\begin{letter}{Professor D.~Osei\\Editor}
\opening{Dear Professor Osei,}
We are pleased to submit our manuscript.
% a note to self
\closing{Yours sincerely,}
\cc{Dr.\ P.~Lind}
\encl{Manuscript}
\ps{P.S. The data are deposited.}
\end{letter}`;

describe("letter class", () => {
  it("draws the letter with its head, lines and signature", () => {
    const source = document(letter);
    const blocks = all(source);
    expect(blocks.some((node) => node.type === "latexRawBlock")).toBe(false);
    const container = blocks.find((node) => node.attrs?.environment === "letter")!;
    expect(container.attrs?.layout.letter).toEqual({
      known: true,
      address: "Department of Chemistry\n12 College Road",
      date: null,
      recipient: "Professor D.\u00a0Osei\nEditor",
      signature: "Dr. Yara Haddad\nAssociate Professor",
    });
    expect(
      ["opening", "closing", "cc", "encl", "ps"].map((name) => line(blocks, name).attrs?.body),
    ).toEqual([
      "Dear Professor Osei,",
      "Yours sincerely,",
      "Dr. P.\u00a0Lind",
      "Manuscript",
      "P.S. The data are deposited.",
    ]);
  });

  it("prints the sender and signer current at the opening and the closing", () => {
    const head = "\\documentclass{letter}\n\\address{Old}\n\\signature{Old Sign}";
    const local = document(
      "\\begin{letter}{R}\n\\address{New}\n\\opening{Dear R,}\nText.\n\\signature{New Sign}\n\\closing{Yours,}\n\\end{letter}",
      head,
    );
    const letterOf = (source: string) =>
      all(source)
        .filter((node) => node.attrs?.environment === "letter")
        .map((node) => {
          const { address, signature, known } = node.attrs!.layout.letter;
          return { address, signature, known };
        });
    expect(letterOf(local)).toEqual([{ address: "New", signature: "New Sign", known: true }]);
    // A name prints where no signature is set.
    const named = document(
      "\\begin{letter}{R}\n\\opening{Dear R,}\n\\closing{Yours,}\n\\end{letter}",
      "\\documentclass{letter}\n\\name{Alex}",
    );
    expect(letterOf(named)[0]?.signature).toBe("Alex");
    // An explicitly empty signature prints the name too.
    const emptied = document(
      "\\begin{letter}{Pat}\n\\opening{Hi}\n\\closing{Bye}\n\\end{letter}",
      head.replace("\\signature{Old Sign}", "\\name{Good}\n\\signature{}"),
    );
    expect(letterOf(emptied)[0]?.signature).toBe("Good");
    // A letter whose \\opening the document redefines has no letter head.
    const replaced = document(
      "\\begin{letter}{Pat}\n\\opening{Hi}\n\\closing{Bye}\n\\end{letter}",
      "\\documentclass{letter}\n\\address{East}\n\\renewcommand{\\opening}[1]{}",
    );
    expect(all(replaced).some((node) => node.attrs?.layout?.letter)).toBe(false);
    expect(all(replaced).some((node) => node.attrs?.environment === "opening")).toBe(false);
    // A declaration between letters changes the letters after it, not those before.
    const two = document(
      "\\begin{letter}{A}\n\\opening{Hi,}\n\\closing{Bye,}\n\\end{letter}\n\\signature{Second}\n\\begin{letter}{B}\n\\opening{Hi,}\n\\closing{Bye,}\n\\end{letter}",
      head,
    );
    expect(letterOf(two).map((letter) => letter.signature)).toEqual(["Old Sign", "Second"]);
    // A local declaration ends with its letter.
    const after = document(
      "\\begin{letter}{A}\n\\signature{Inside}\n\\opening{Hi,}\n\\closing{Bye,}\n\\end{letter}\n\\begin{letter}{B}\n\\opening{Hi,}\n\\closing{Bye,}\n\\end{letter}",
      head,
    );
    expect(letterOf(after).map((letter) => letter.signature)).toEqual(["Inside", "Old Sign"]);
    // One Visual cannot read hides the head and the signer.
    const unread = document(
      "\\begin{letter}{A}\n\\opening{Hi,}\n\\closing{Bye,}\n\\end{letter}",
      `${head}\n\\newcommand{\\from}{\\address{X}}`,
    );
    expect(letterOf(unread)).toEqual([{ address: "Old", signature: null, known: false }]);
    for (const source of [local, two, after, unread]) {
      const projection = projectLatexVisualDocument(source);
      expect(applyLatexVisualDocumentChange(source, projection, projection.content)?.source).toBe(
        source,
      );
    }
    expect(edit(local, setLine("closing", "Yours ever,"))).toBe(
      local.replace("Yours,", "Yours ever,"),
    );
  });

  it("writes typing in a letter line and nothing else", () => {
    bothEndings(letter, (body) => {
      const source = document(body);
      expect(edit(source, setLine("opening", "Dear Professor Osei and colleagues,"))).toBe(
        document(body.replace("Osei,}", "Osei and colleagues,}")),
      );
      expect(edit(source, setLine("closing", "Yours faithfully,"))).toBe(
        document(body.replace("sincerely", "faithfully")),
      );
      expect(edit(source, setLine("encl", "Manuscript; data"))).toBe(
        document(body.replace("{Manuscript}", "{Manuscript; data}")),
      );
      const changed = edit(source, (doc) => {
        const text = nodes(doc).find((node) => node.text?.includes("manuscript."))!;
        text.text = text.text!.replace("manuscript.", "manuscript today.");
      });
      expect(changed).toBe(document(body.replace("manuscript.", "manuscript today.")));
    });
  });

  it("locks a line whose text holds commands", () => {
    const source = document(letter.replace("Dr.\\ P.~Lind", "\\textsc{P. Lind}"));
    expect(line(all(source), "cc").attrs?.body).toBe("P. Lind");
    expect(line(all(source), "cc").attrs?.sourceMeta.bodyEditable).toBeUndefined();
    expect(edit(source, setLine("cc", "P. Lind, Dean"))).toBeNull();
  });

  it("shows a date the preamble sets", () => {
    const source = document(letter, `${preamble}\n\\date{4 December 2026}`);
    const container = all(source).find((node) => node.attrs?.environment === "letter")!;
    expect(container.attrs?.layout.letter.date).toBe("4 December 2026");
  });

  it("reads letter lines only in the letter class", () => {
    const source = document(
      "\\begin{letter}{X}\n\\opening{Dear X,}\nText.\n\\end{letter}",
      "\\documentclass{article}",
    );
    expect(all(source).some((node) => node.attrs?.environment === "opening")).toBe(false);
  });
});
