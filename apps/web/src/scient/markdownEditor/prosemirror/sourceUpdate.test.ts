import {
  applyMarkdownSourcePatches,
  createMarkdownSourceLedger,
  type MarkdownExternalUpdate,
  type MarkdownSourceLedger,
  type MarkdownSourcePatch,
} from "@scientfactory/scient-markdown";
import { undo } from "prosemirror-history";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { EditorState, Plugin, TextSelection } from "prosemirror-state";
import { ReplaceStep, type Step } from "prosemirror-transform";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  MarkdownLedgerCancelledError,
  MarkdownLedgerRefusedError,
  type MarkdownLedgerParser,
} from "../parsing/markdownLedgerWorker";
import { createScientMarkdownProjection } from "./projection";
import { ScientReplaceBlocksStep } from "./replaceBlocksStep";
import {
  prepareScientMarkdownProjection,
  ScientProseMirrorSession,
  type ScientSourceUpdate,
} from "./session";
import {
  applyScientSourceUpdate,
  buildScientSourceUpdateNodesNow,
  planScientSourceUpdate,
} from "./sourceUpdate";

/** A node's JSON without the source ids, which only name blocks. */
function meaning(node: ProseMirrorNode): unknown {
  return JSON.parse(
    JSON.stringify(node.toJSON(), (key, value: unknown) =>
      key === "sourceId" || key === "sourceCopyId" ? undefined : value,
    ),
  );
}

function updateOf(
  session: ScientProseMirrorSession,
  patches: ReadonlyArray<MarkdownSourcePatch>,
): MarkdownExternalUpdate {
  const previousSource = session.session.draftSource;
  return {
    source: applyMarkdownSourcePatches(previousSource, patches),
    patches,
    previousSource,
    editVersion: session.session.editVersion + 1,
  } as unknown as MarkdownExternalUpdate;
}

function applyReady(update: ScientSourceUpdate): void {
  expect(update.kind).toBe("ready");
  if (update.kind !== "ready") return;
  expect(update.apply()).toBe(true);
}

function children(node: ProseMirrorNode): ProseMirrorNode[] {
  const nodes: ProseMirrorNode[] = [];
  node.forEach((child) => nodes.push(child));
  return nodes;
}

/**
 * A parser that holds every parse until `release()`, then answers it and every later one at
 * once, for deterministic pending updates.
 */
function heldParser(refuse?: (source: string) => boolean) {
  const waiting: Array<() => void> = [];
  let open = false;
  const parser: MarkdownLedgerParser = {
    usesWorker: false,
    dispose() {},
    parse(source: string, signal?: AbortSignal): Promise<MarkdownSourceLedger> {
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(new MarkdownLedgerCancelledError());
        signal?.addEventListener("abort", onAbort, { once: true });
        const answer = () => {
          signal?.removeEventListener("abort", onAbort);
          if (signal?.aborted) return;
          if (refuse?.(source)) reject(new MarkdownLedgerRefusedError("refused"));
          else resolve(createMarkdownSourceLedger(source));
        };
        if (open) answer();
        else waiting.push(answer);
      });
    },
  };
  const release = () => {
    open = true;
    for (const answer of waiting.splice(0)) answer();
  };
  return { parser, release };
}

const longSource = Array.from(
  { length: 900 },
  (_, index) => `Paragraph ${index} with some words to make it long enough.\n`,
).join("\n");

describe("rich source updates", () => {
  it("keeps every unchanged node, including the neighbours a window re-parses", () => {
    const source = "# Title\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
    const session = new ScientProseMirrorSession({ source, revision: "r0" });
    const before = children(session.state.doc);
    const at = source.indexOf("Second") + "Second".length;
    applyReady(
      session.prepareSourceUpdate(
        updateOf(session, [{ start: at, end: at, replacement: " edited" }]),
      ),
    );
    const after = children(session.state.doc);
    expect(after).toHaveLength(4);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[2]).not.toBe(before[2]);
    expect(after[3]).toBe(before[3]);
    expect(session.session.draftSource).toContain("Second edited paragraph.");
  });

  it("keeps an edited block's identity only while it is the same kind of block", () => {
    const source = "First paragraph.\n\n- one\n- two\n\nLast paragraph.\n";
    const session = new ScientProseMirrorSession({ source, revision: "r0", mode: "write" });
    const ids = () => children(session.state.doc).map((node) => String(node.attrs.sourceId));
    const replace = (from: string, to: string) => {
      const start = session.session.draftSource.indexOf(from);
      applyReady(
        session.prepareSourceUpdate(
          updateOf(session, [{ start, end: start + from.length, replacement: to }]),
        ),
      );
    };
    const original = ids();
    // Text in a paragraph and in a list item: the same blocks, edited.
    replace("First", "Changed");
    replace("two", "2nd");
    expect(ids()).toEqual(original);
    // A paragraph that became a heading, and one that became two, are other blocks.
    replace("Changed", "# Changed");
    expect(ids()[0]).not.toBe(original[0]);
    expect(ids().slice(1)).toEqual(original.slice(1));
    replace("Last paragraph.", "Last.\n\nParagraph.");
    expect(ids().slice(2)).not.toContain(original[2]);
    expect(new Set(ids()).size).toBe(4);
    // The kept identity names the new text: an edit in Rendered patches that, not the old text.
    const { state } = session;
    const at = state.doc.child(0).nodeSize + 3;
    session.applyTransaction(state.tr.insertText("!", at), "user");
    expect(session.session.draftSource).toBe(
      "# Changed paragraph.\n\n- !one\n- 2nd\n\nLast.\n\nParagraph.\n",
    );
  });

  it("reserves an edited paragraph's identity before naming earlier insertions", () => {
    const source = "One.\n\nTwo.\n\nThree.\n\nFour.\n";
    const { document, ledger, parseEnvironment } = createScientMarkdownProjection(source);
    const patches = [
      { start: 6, end: 6, replacement: "A.\n\nB.\n\n" },
      { start: 12, end: 17, replacement: "Changed" },
    ];
    // The whole parser numbers blocks by position, so B gets the old identity of Three.
    const nextLedger = createMarkdownSourceLedger(applyMarkdownSourcePatches(source, patches));
    const plan = planScientSourceUpdate({
      document,
      ranges: ledger.blocks.map(({ start, end }) => ({ from: start, to: end })),
      previous: { ledger, environment: parseEnvironment },
      nextLedger,
      patches,
    });
    const state = EditorState.create({ doc: document });
    const result = applyScientSourceUpdate(state, plan, buildScientSourceUpdateNodesNow(plan));
    const nodes = children(result!.state.doc);
    expect(nodes.map((node) => node.textContent)).toEqual([
      "One.",
      "A.",
      "B.",
      "Two.",
      "Changed.",
      "Four.",
    ]);
    expect(nodes[4]!.attrs.sourceId).toBe(document.child(2).attrs.sourceId);
    expect(new Set(nodes.map((node) => node.attrs.sourceId)).size).toBe(nodes.length);
  });

  it("slices a local definition edit that changes links throughout a long document", async () => {
    const source =
      Array.from({ length: 900 }, (_, index) => `Paragraph ${index} links to [a].\n\n`).join("") +
      "[a]: https://one.example\n";
    const session = new ScientProseMirrorSession({ source, revision: "r0" });
    const start = source.indexOf("one.example");
    const linkChange = (replacement: string) =>
      updateOf(session, [{ start, end: start + 3, replacement }]);
    const obsolete = session.prepareSourceUpdate(linkChange("two"));
    expect(obsolete.kind).toBe("pending");
    if (obsolete.kind !== "pending") return;
    // A newer destination supersedes a build which already read some of the same blocks.
    obsolete.cancel();
    await obsolete.ready;
    const update = linkChange("three");
    const prepared = session.prepareSourceUpdate(update);
    expect(prepared.kind).toBe("pending");
    if (prepared.kind !== "pending") return;
    expect(session.session.draftSource).toBe(source);
    const outcome = await prepared.ready;
    if (outcome.kind !== "ready") throw new Error(`expected ready, got ${outcome.kind}`);
    expect(outcome.apply()).toBe(true);
    expect(meaning(session.state.doc)).toEqual(
      meaning(createScientMarkdownProjection(update.source).document),
    );
  });

  it("keeps the unchanged blocks between separate edits and a selection inside them", () => {
    const blocks = Array.from({ length: 12 }, (_, index) => `Block ${index}.`);
    const source = blocks.join("\n\n") + "\n";
    const session = new ScientProseMirrorSession({ source, revision: "r0" });
    // The caret sits inside "Block 5." (between the two edits), after a typed edit to undo.
    let caret = 0;
    session.state.doc.forEach((node, offset, index) => {
      if (index === 5) caret = offset + 3;
    });
    session.applyTransaction(
      session.state.tr.setSelection(TextSelection.create(session.state.doc, caret)),
      "user",
    );
    session.applyTransaction(session.state.tr.insertText("y"), "user");
    const typed = session.session.draftSource;
    const caretAfterTyping = session.state.selection.head;
    const before = children(session.state.doc);
    const first = typed.indexOf("Block 2.");
    const last = typed.indexOf("Block 9.");
    applyReady(
      session.prepareSourceUpdate(
        updateOf(session, [
          { start: first, end: first + 5, replacement: "Part" },
          { start: last, end: last + 5, replacement: "Part" },
        ]),
      ),
    );
    const after = children(session.state.doc);
    after.forEach((node, index) => {
      if (index === 2 || index === 9) expect(node).not.toBe(before[index]);
      else expect(node).toBe(before[index]);
    });
    // The caret stays on the same character: the edit before it ("Block" → "Part") is one
    // shorter. Undo still takes back the typed letter alone.
    expect(session.state.selection.head).toBe(caretAfterTyping - 1);
    expect(session.state.doc.resolve(session.state.selection.head).parent).toBe(after[5]);
    const edited = session.session.draftSource;
    undo(session.state, (transaction) => session.applyTransaction(transaction, "user"));
    expect(session.session.draftSource).toBe(edited.replace("Blyock 5.", "Block 5."));
    expect(session.session.draftSource).toContain("Part 2.");
    expect(session.session.draftSource).toContain("Part 9.");
  });

  it("keeps all nodes when only trailing whitespace changes", () => {
    const source = "Para one.\n\nPara two.\n";
    const session = new ScientProseMirrorSession({ source, revision: "r0" });
    const before = children(session.state.doc);
    applyReady(
      session.prepareSourceUpdate(
        updateOf(session, [{ start: source.length, end: source.length, replacement: "\n\n  \n" }]),
      ),
    );
    expect(children(session.state.doc)).toEqual(before);
    children(session.state.doc).forEach((node, index) => expect(node).toBe(before[index]));
    expect(session.session.draftSource).toBe(source + "\n\n  \n");
  });

  it("matches a fresh projection after random edits", () => {
    const pieces = [
      "# Heading\n",
      "Text with **bold** and [ref][a].\n",
      "- item one\n- item two\n",
      "> quote\n",
      "```js\nlet x = 1;\n```\n",
      "| a | b |\n| - | - |\n| 1 | 2 |\n",
      "$$\nx^2\n$$\n",
      "[a]: https://example.com\n",
      "Footnote[^n].\n",
      "[^n]: The note.\n",
      "    indented code\n",
      "1. first\n2. second\n",
      "",
      "\n",
      "---\n",
      '<div dir="rtl">\n\nשלום\n\n</div>\n',
    ];
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % limit;
    };
    for (let run = 0; run < 24; run += 1) {
      const source = Array.from({ length: 8 }, () => pieces[random(pieces.length)]).join("\n");
      const session = new ScientProseMirrorSession({ source, revision: "r0" });
      for (let step = 0; step < 10; step += 1) {
        const current = session.session.draftSource;
        const start = random(current.length + 1);
        const end = Math.min(current.length, start + random(12));
        const replacement =
          random(3) === 0 ? "" : pieces[random(pieces.length)]!.slice(0, random(30));
        const patch = { start, end, replacement };
        const update = updateOf(session, [patch]);
        let fresh: ReturnType<typeof createScientMarkdownProjection> | null = null;
        try {
          fresh = createScientMarkdownProjection(update.source);
        } catch {
          fresh = null;
        }
        const prepared = session.prepareSourceUpdate(update);
        if (!fresh) {
          expect(prepared.kind).toBe("failed");
          continue;
        }
        applyReady(prepared);
        expect(session.session.draftSource).toBe(update.source);
        expect(meaning(session.state.doc)).toEqual(meaning(fresh.document));
      }
    }
  });

  it("refuses text the parser refuses without throwing, and stays usable", async () => {
    // No Markdown text is known to make the parser refuse: this parser refuses an open fence.
    const { parser, release } = heldParser((source) => source.startsWith("```"));
    release();
    const session = new ScientProseMirrorSession({
      source: longSource,
      revision: "r0",
      ledgerParser: parser,
    });
    const before = session.state;
    const prepared = session.prepareSourceUpdate(
      updateOf(session, [{ start: 0, end: 0, replacement: "```\n" }]),
    );
    if (prepared.kind !== "pending") throw new Error("expected pending");
    expect((await prepared.ready).kind).toBe("failed");
    expect(session.state).toBe(before);
    expect(session.session.draftSource).toBe(longSource);
    applyReady(
      session.prepareSourceUpdate(updateOf(session, [{ start: 0, end: 0, replacement: "u\n\n" }])),
    );
    expect(session.session.draftSource).toBe(`u\n\n${longSource}`);
  });

  it("prepares a whole parse of a long text off the main thread", async () => {
    const { parser, release } = heldParser();
    const session = new ScientProseMirrorSession({
      source: longSource,
      revision: "r0",
      ledgerParser: parser,
    });
    const before = children(session.state.doc);
    // An open fence at the top changes how everything after it reads: a whole parse.
    const update = updateOf(session, [{ start: 0, end: 0, replacement: "```\n" }]);
    const prepared = session.prepareSourceUpdate(update);
    expect(prepared.kind).toBe("pending");
    if (prepared.kind !== "pending") return;
    expect(session.state.doc.childCount).toBe(before.length);
    release();
    const outcome = await prepared.ready;
    expect(outcome.kind).toBe("ready");
    if (outcome.kind !== "ready") return;
    expect(outcome.targetVersion).toBe(update.editVersion);
    expect(outcome.apply()).toBe(true);
    expect(session.session.draftSource).toBe(update.source);
    expect(meaning(session.state.doc)).toEqual(
      meaning(createScientMarkdownProjection(update.source).document),
    );
  });

  it("drops a pending update a newer one replaces, or one the editor moved past", async () => {
    const { parser, release } = heldParser();
    const session = new ScientProseMirrorSession({
      source: longSource,
      revision: "r0",
      ledgerParser: parser,
    });
    const first = session.prepareSourceUpdate(
      updateOf(session, [{ start: 0, end: 0, replacement: "```\n" }]),
    );
    const second = session.prepareSourceUpdate(
      updateOf(session, [{ start: 0, end: 0, replacement: "~~~\n" }]),
    );
    expect(first.kind).toBe("pending");
    expect(second.kind).toBe("pending");
    if (first.kind !== "pending" || second.kind !== "pending") return;
    // The editor changes before the second is ready.
    session.applyTransaction(session.state.tr.insertText("x", 1), "user");
    release();
    expect((await first.ready).kind).toBe("cancelled");
    const late = await second.ready;
    if (late.kind === "ready") expect(late.apply()).toBe(false);
    else expect(late.kind).toBe("stale");
    expect(session.session.draftSource.startsWith("xParagraph 0")).toBe(true);
  });

  it("keeps a pending update through a selection change, and keeps the selection", async () => {
    const { parser, release } = heldParser();
    const session = new ScientProseMirrorSession({
      source: longSource,
      revision: "r0",
      ledgerParser: parser,
    });
    const update = updateOf(session, [{ start: 0, end: 0, replacement: "```\n" }]);
    const prepared = session.prepareSourceUpdate(update);
    if (prepared.kind !== "pending") throw new Error("expected pending");
    const doc = session.state.doc;
    const at = doc.child(0).nodeSize + 3;
    session.applyTransaction(session.state.tr.setSelection(TextSelection.create(doc, at)), "user");
    release();
    const outcome = await prepared.ready;
    expect(outcome.kind).toBe("ready");
    if (outcome.kind !== "ready") return;
    expect(outcome.apply()).toBe(true);
    expect(session.session.draftSource).toBe(update.source);
    expect(session.state.selection.head).not.toBe(1);
  });

  it("keeps a whole parse the editor outdated, so the next prepare needs none", async () => {
    let parses = 0;
    const held = heldParser();
    const parser: MarkdownLedgerParser = {
      ...held.parser,
      parse: (source, signal) => {
        parses += 1;
        return held.parser.parse(source, signal);
      },
    };
    const session = new ScientProseMirrorSession({
      source: longSource,
      revision: "r0",
      ledgerParser: parser,
    });
    /** Text at both ends of the document: a whole parse. */
    const bothEnds = () => {
      const end = session.session.draftSource.length;
      return updateOf(session, [
        { start: 0, end: 0, replacement: "Intro.\n\n" },
        { start: end, end, replacement: "\nOutro.\n" },
      ]);
    };
    const first = session.prepareSourceUpdate(bothEnds());
    if (first.kind !== "pending") throw new Error("expected pending");
    // A replaced document (as the Source view of the pair sends it) does not stop the parse,
    // nor does an update shown at once (as Rendered's undo prepares one).
    session.replaceUserSource(longSource.replace("Paragraph 9 ", "Paragraph nine "));
    const at = session.session.draftSource.indexOf("Paragraph 20 ");
    applyReady(
      session.prepareSourceUpdate(updateOf(session, [{ start: at, end: at, replacement: "A" }])),
    );
    held.release();
    expect((await first.ready).kind).toBe("stale");
    const parsed = parses;
    const next = bothEnds();
    applyReady(session.prepareSourceUpdate(next));
    expect(parses).toBe(parsed);
    expect(meaning(session.state.doc)).toEqual(
      meaning(createScientMarkdownProjection(next.source).document),
    );
  });

  describe("a retry after a whole parse that changes the whole document", () => {
    function outdatedWholeParse(
      source = longSource,
      replaced = source.replaceAll("Paragraph", "Section"),
    ) {
      let parses = 0;
      const held = heldParser();
      const parser: MarkdownLedgerParser = {
        ...held.parser,
        parse: (source, signal) => {
          parses += 1;
          return held.parser.parse(source, signal);
        },
      };
      const session = new ScientProseMirrorSession({
        source,
        revision: "r0",
        ledgerParser: parser,
      });
      const whole = () =>
        updateOf(session, [
          { start: 0, end: session.session.draftSource.length, replacement: replaced },
        ]);
      /** The writer types a word in Rendered. */
      const type = (word: string) => {
        session.applyTransaction(session.state.tr.insertText(word, 1), "user");
        expect(session.session.draftSource.startsWith(word)).toBe(true);
      };
      return { session, held, whole, type, parses: () => parses };
    }

    it("builds the new blocks in slices, with no new parse", async () => {
      const { session, held, whole, type, parses } = outdatedWholeParse();
      const first = session.prepareSourceUpdate(whole());
      if (first.kind !== "pending") throw new Error("expected pending");
      type("A");
      held.release();
      expect((await first.ready).kind).toBe("stale");
      const parsed = parses();
      const before = session.state;

      const retry = session.prepareSourceUpdate(whole());
      if (retry.kind !== "pending") throw new Error("expected pending");
      expect(session.state).toBe(before);
      const outcome = await retry.ready;
      if (outcome.kind !== "ready") throw new Error(`expected ready, got ${outcome.kind}`);
      expect(outcome.apply()).toBe(true);
      expect(parses()).toBe(parsed);
      expect(meaning(session.state.doc)).toEqual(
        meaning(createScientMarkdownProjection(session.session.draftSource).document),
      );
      expect(session.session.draftSource).toBe(longSource.replaceAll("Paragraph", "Section"));
    });

    /** Too many blocks to build in one slice anywhere, none of them built before. */
    const heavy = (word: string) =>
      Array.from(
        { length: 2000 },
        (_, index) =>
          `${word} ${index} with *some* **marked** words, \`code\` and [a link](u${index}).\n`,
      ).join("\n");

    /** A whole parse of `replaced` the writer outdated, kept for the next prepare. */
    async function outdatedHeavyParse(replaced: string) {
      const outdated = outdatedWholeParse(heavy("Line"), replaced);
      const first = outdated.session.prepareSourceUpdate(outdated.whole());
      if (first.kind !== "pending") throw new Error("expected pending");
      outdated.type("A");
      outdated.held.release();
      expect((await first.ready).kind).toBe("stale");
      return outdated;
    }

    it("drops a sliced build a newer prepare replaces", async () => {
      const replaced = heavy("Dropped-build line");
      const { session, whole } = await outdatedHeavyParse(replaced);
      // The slices wait on timers this test runs.
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        const superseded = session.prepareSourceUpdate(whole());
        if (superseded.kind !== "pending") throw new Error("expected pending");
        expect(vi.getTimerCount()).toBe(1);
        const newer = session.prepareSourceUpdate(whole());
        if (newer.kind !== "pending") throw new Error("expected pending");
        await vi.runAllTimersAsync();
        expect((await superseded.ready).kind).toBe("cancelled");
        const outcome = await newer.ready;
        if (outcome.kind !== "ready") throw new Error(`expected ready, got ${outcome.kind}`);
        expect(outcome.apply()).toBe(true);
        expect(session.session.draftSource).toBe(replaced);
      } finally {
        vi.useRealTimers();
      }
    });

    it("shows the change to a writer who types during every round", async () => {
      const replaced = heavy("Typed-round line");
      const { session, whole, type, parses } = await outdatedHeavyParse(replaced);
      const parsed = parses();
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        // Each round builds one slice before the writer's next key makes it stale, and keeps
        // what it built: the rounds get through the blocks.
        let shown: MarkdownExternalUpdate | null = null;
        let interrupted = 0;
        for (let round = 0; round < 2000 && shown === null; round += 1) {
          const update = whole();
          const prepared = session.prepareSourceUpdate(update);
          if (prepared.kind !== "pending")
            throw new Error(`expected pending, got ${prepared.kind}`);
          if (vi.getTimerCount() === 0) {
            const outcome = await prepared.ready;
            if (outcome.kind !== "ready") throw new Error(`expected ready, got ${outcome.kind}`);
            expect(outcome.apply()).toBe(true);
            shown = update;
          } else {
            type("B");
            await vi.runAllTimersAsync();
            expect((await prepared.ready).kind).toBe("stale");
            interrupted += 1;
          }
        }
        if (shown === null) throw new Error("the change was never shown");
        expect(interrupted).toBeGreaterThan(0);
        expect(parses()).toBe(parsed);
        expect(session.session.draftSource).toBe(replaced);
        expect(meaning(session.state.doc)).toEqual(
          meaning(createScientMarkdownProjection(replaced).document),
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("cancels on request and reports a refused whole parse as failed", async () => {
    const cancelled = heldParser();
    const session = new ScientProseMirrorSession({
      source: longSource,
      revision: "r0",
      ledgerParser: cancelled.parser,
    });
    const prepared = session.prepareSourceUpdate(
      updateOf(session, [{ start: 0, end: 0, replacement: "```\n" }]),
    );
    if (prepared.kind !== "pending") throw new Error("expected pending");
    prepared.cancel();
    expect((await prepared.ready).kind).toBe("cancelled");

    const refused = heldParser((source) => source.startsWith("```"));
    const other = new ScientProseMirrorSession({
      source: longSource,
      revision: "r0",
      ledgerParser: refused.parser,
    });
    const failing = other.prepareSourceUpdate(
      updateOf(other, [{ start: 0, end: 0, replacement: "```\n" }]),
    );
    if (failing.kind !== "pending") throw new Error("expected pending");
    refused.release();
    expect((await failing.ready).kind).toBe("failed");
    expect(other.session.draftSource).toBe(longSource);
  });

  it("returns stale for an update based on another draft", () => {
    const session = new ScientProseMirrorSession({ source: "One.\n", revision: "r0" });
    const update = {
      source: "Two.\n",
      patches: [{ start: 0, end: 3, replacement: "Two" }],
      previousSource: "Other.\n",
      editVersion: 1,
    } as unknown as MarkdownExternalUpdate;
    expect(session.prepareSourceUpdate(update).kind).toBe("stale");
  });

  it("prepares a long document for opening and the session reuses it", async () => {
    const { parser, release } = heldParser();
    const preparing = prepareScientMarkdownProjection(longSource, { ledgerParser: parser });
    release();
    const projection = await preparing;
    expect(meaning(projection.document)).toEqual(
      meaning(createScientMarkdownProjection(longSource).document),
    );
    const session = new ScientProseMirrorSession({
      source: longSource,
      revision: "r0",
      projection,
    });
    expect(session.state.doc).toBe(projection.document);
    // Its ledger serves the next bounded edit.
    const at = longSource.indexOf("Paragraph 5 ");
    applyReady(
      session.prepareSourceUpdate(updateOf(session, [{ start: at, end: at, replacement: "New " }])),
    );
    expect(session.session.draftSource).toContain("New Paragraph 5 ");
  });

  it("refuses to prepare unreadable text and honours abort", async () => {
    const refusing = heldParser(() => true);
    refusing.release();
    await expect(
      prepareScientMarkdownProjection(longSource, { ledgerParser: refusing.parser }),
    ).rejects.toBeInstanceOf(MarkdownLedgerRefusedError);
    const controller = new AbortController();
    const { parser } = heldParser();
    const preparing = prepareScientMarkdownProjection(longSource, {
      ledgerParser: parser,
      signal: controller.signal,
    });
    controller.abort();
    await expect(preparing).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
  });

  describe("repeated blocks follow the patches, not their likeness", () => {
    const prefix = "Opening.\n\n";
    const chunk = "Repeated.\n\n";
    const source = prefix + chunk.repeat(2) + "Last.\n";
    const caretIn = (session: ScientProseMirrorSession, index: number) => {
      let position = 0;
      session.state.doc.forEach((node, offset, at) => {
        if (at === index) position = offset + 4;
      });
      session.applyTransaction(
        session.state.tr.setSelection(TextSelection.create(session.state.doc, position)),
        "user",
      );
      return position;
    };
    const offsetOf = (node: ProseMirrorNode, nodes: ProseMirrorNode[]) =>
      nodes.slice(0, nodes.indexOf(node)).reduce((sum, child) => sum + child.nodeSize, 0);

    it.each([
      // [name, patch, node holding the caret before, where that node is after]
      [
        "an equal block inserted before it",
        { start: prefix.length, end: prefix.length, replacement: chunk },
        1,
        2,
      ],
      [
        "an equal block inserted after it",
        { start: prefix.length + 9, end: prefix.length + 9, replacement: "\n\nRepeated." },
        1,
        1,
      ],
      [
        "the equal block before it removed",
        { start: prefix.length, end: prefix.length + chunk.length, replacement: "" },
        2,
        1,
      ],
      [
        "the equal block after it removed",
        {
          start: prefix.length + chunk.length,
          end: prefix.length + 2 * chunk.length,
          replacement: "",
        },
        1,
        1,
      ],
      [
        "whitespace between them changed",
        { start: prefix.length + 9, end: prefix.length + 11, replacement: "\n\n\n" },
        2,
        2,
      ],
    ] as const)("keeps the node and the caret for %s", (_name, patch, from, to) => {
      const session = new ScientProseMirrorSession({ source, revision: "r0", mode: "write" });
      const before = children(session.state.doc);
      const position = caretIn(session, from);
      const offset = position - offsetOf(before[from]!, before);
      applyReady(session.prepareSourceUpdate(updateOf(session, [patch])));
      const after = children(session.state.doc);
      expect(after[to]).toBe(before[from]);
      expect(session.state.selection.head).toBe(offsetOf(after[to]!, after) + offset);
      expect(meaning(session.state.doc)).toEqual(
        meaning(createScientMarkdownProjection(session.session.draftSource).document),
      );
    });

    it("rebuilds an edited repeated block instead of keeping its twin", () => {
      const session = new ScientProseMirrorSession({ source, revision: "r0", mode: "write" });
      const before = children(session.state.doc);
      const at = prefix.length + chunk.length + 3;
      applyReady(
        session.prepareSourceUpdate(
          updateOf(session, [{ start: at, end: at + 1, replacement: "p" }]),
        ),
      );
      const after = children(session.state.doc);
      expect(after[1]).toBe(before[1]);
      expect(after[2]).not.toBe(before[2]);
      expect(after[2]!.textContent).toBe("Reppated.");
      expect(after[3]).toBe(before[3]);
    });

    it("keeps the right twin across a whole parse in the worker", async () => {
      const { parser, release } = heldParser();
      const long = longSource + "\n" + chunk.repeat(2) + "End.\n";
      const session = new ScientProseMirrorSession({
        source: long,
        revision: "r0",
        ledgerParser: parser,
      });
      const before = children(session.state.doc);
      const first = before.length - 3;
      caretIn(session, first);
      const start = long.length - "End.\n".length - 2 * chunk.length;
      // An open fence at the top forces a whole parse; the twin before the caret is removed.
      const update = updateOf(session, [
        { start: 0, end: 0, replacement: "~~~\n~~~\n\n" },
        { start, end: start + chunk.length, replacement: "" },
      ]);
      const prepared = session.prepareSourceUpdate(update);
      expect(prepared.kind).toBe("pending");
      if (prepared.kind !== "pending") return;
      release();
      const outcome = await prepared.ready;
      expect(outcome.kind).toBe("ready");
      if (outcome.kind !== "ready") return;
      expect(outcome.apply()).toBe(true);
      const after = children(session.state.doc);
      // The removed twin is gone; the other (after it) is still the same node.
      expect(after[after.length - 2]).toBe(before[before.length - 2]);
      expect(after[after.length - 1]).toBe(before[before.length - 1]);
      expect(meaning(session.state.doc)).toEqual(
        meaning(createScientMarkdownProjection(update.source).document),
      );
    });
  });

  describe("many scattered changes", () => {
    const blocks = 1200;
    const source = Array.from(
      { length: blocks },
      (_, index) => `Paragraph ${index} text.\n\n`,
    ).join("");
    const edited = (index: number) => index % 2 === 0;
    /** "Paragraph" -> "Changed" in every even block of `text`. */
    const patches = (text = source): MarkdownSourcePatch[] =>
      [...text.matchAll(/(?:^|\n\n)(Par\w*graph) (\d+) /gu)].flatMap((match) => {
        if (!edited(Number(match[2]))) return [];
        const start = match.index + match[0].indexOf(match[1]!);
        return [{ start, end: start + match[1]!.length, replacement: "Changed" }];
      });

    it("keeps unchanged nodes, the caret and undo through a worker update", async () => {
      const { parser, release } = heldParser();
      const session = new ScientProseMirrorSession({
        source,
        revision: "r0",
        ledgerParser: parser,
      });
      // A typed letter in block 601 (unchanged), to undo afterwards.
      let caret = 0;
      session.state.doc.forEach((node, offset, index) => {
        if (index === 601) caret = offset + 4;
      });
      session.applyTransaction(
        session.state.tr.setSelection(TextSelection.create(session.state.doc, caret)),
        "user",
      );
      session.applyTransaction(session.state.tr.insertText("q"), "user");
      const before = children(session.state.doc);
      const update = updateOf(session, patches(session.session.draftSource));
      const prepared = session.prepareSourceUpdate(update);
      expect(prepared.kind).toBe("pending");
      if (prepared.kind !== "pending") return;
      release();
      const outcome = await prepared.ready;
      expect(outcome.kind).toBe("ready");
      if (outcome.kind !== "ready") return;
      expect(outcome.apply()).toBe(true);
      const after = children(session.state.doc);
      const lost = after.flatMap((node, index) =>
        !edited(index) && node !== before[index] ? [index] : [],
      );
      expect(lost).toEqual([]);
      after.forEach((node, index) => {
        if (edited(index)) expect(node).not.toBe(before[index]);
      });
      // Each of the 301 edits before block 601 is two shorter ("Paragraph" -> "Changed").
      expect(session.state.selection.head).toBe(caret + 1 - 2 * 301);
      expect(meaning(session.state.doc)).toEqual(
        meaning(createScientMarkdownProjection(update.source).document),
      );
      undo(session.state, (transaction) => session.applyTransaction(transaction, "user"));
      expect(session.session.draftSource).toBe(
        update.source.replace("Parqagraph 601", "Paragraph 601"),
      );
    });

    it("bounds the work: one step for the whole update", () => {
      const steps: Step[][] = [];
      const recorder = new Plugin({
        filterTransaction: (transaction) => {
          if (transaction.docChanged) steps.push(transaction.steps);
          return true;
        },
      });
      const projection = createScientMarkdownProjection(source);
      const state = EditorState.create({ doc: projection.document, plugins: [recorder] });
      const ranges = projection.ledger.blocks.map((block) => ({
        from: block.start,
        to: block.end,
      }));
      const changes = patches();
      const nextSource = applyMarkdownSourcePatches(source, changes);
      const plan = planScientSourceUpdate({
        document: state.doc,
        ranges,
        previous: { ledger: projection.ledger, environment: projection.parseEnvironment },
        nextLedger: createMarkdownSourceLedger(nextSource),
        patches: changes,
      });
      expect(plan.fresh).toHaveLength(blocks / 2);
      const result = applyScientSourceUpdate(state, plan, buildScientSourceUpdateNodesNow(plan));
      expect(result).not.toBeNull();
      expect(steps).toHaveLength(1);
      expect(steps[0]).toHaveLength(1);
      expect(steps[0]![0]).toBeInstanceOf(ScientReplaceBlocksStep);
      expect(result!.state.doc.childCount).toBe(blocks);
    });

    it("keeps ordinary steps for a few changes", () => {
      const steps: Step[][] = [];
      const recorder = new Plugin({
        filterTransaction: (transaction) => {
          if (transaction.docChanged) steps.push(transaction.steps);
          return true;
        },
      });
      const projection = createScientMarkdownProjection(source);
      const state = EditorState.create({ doc: projection.document, plugins: [recorder] });
      const ranges = projection.ledger.blocks.map((block) => ({
        from: block.start,
        to: block.end,
      }));
      const changes = patches().slice(0, 3);
      const plan = planScientSourceUpdate({
        document: state.doc,
        ranges,
        previous: { ledger: projection.ledger, environment: projection.parseEnvironment },
        nextLedger: createMarkdownSourceLedger(applyMarkdownSourcePatches(source, changes)),
        patches: changes,
      });
      expect(
        applyScientSourceUpdate(state, plan, buildScientSourceUpdateNodesNow(plan)),
      ).not.toBeNull();
      expect(steps[0]!.every((step) => step instanceof ReplaceStep)).toBe(true);
      expect(steps[0]).toHaveLength(3);
    });
  });
});
