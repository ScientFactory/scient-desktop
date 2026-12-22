import type { Node as ProseMirrorNode } from "prosemirror-model";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import type { DecorationSet } from "prosemirror-view";
import { describe, expect, it } from "vite-plus/test";

import { changedRangesOf, changedTopLevelBlocksOf } from "./changedBlocks";
import {
  buildScientMarkdownDirectionDecorations,
  scientMarkdownDirectionDecorations,
  scientMarkdownDirectionFullBuilds,
} from "./directionPresentation";
import { buildScientMarkdownListGutters, scientMarkdownListGutterDecorations } from "./listGutters";
import { buildScientMarkdownOutline, scientMarkdownOutlineState } from "./outline";
import { buildScientMarkdownPlugins } from "./plugins";
import {
  editorResultReferences,
  scientMarkdownResultReferences,
  scientMarkdownResultsPlugin,
} from "./results";
import { scientMarkdownParser, scientMarkdownSchema } from "./schema";

const RESULT = "r0123456789ab";

const FIXTURE = [
  "# כותרת ראשית",
  "",
  "פסקה בעברית עם מילה English באמצע.",
  "",
  "## Methods",
  "",
  "An English paragraph with **bold** and a footnote.[^a]",
  "",
  "1. first",
  "2. second",
  "   1. nested",
  "   2. nested again",
  "",
  "| עמודה | Column |",
  "| --- | --- |",
  "| ערך | value |",
  "",
  `Table: [Table 1](scient-result:${RESULT}/table1.csv)`,
  "",
  `We found [1204](scient-result:${RESULT}/values.json#/cohort/n) patients.`,
  "",
  "### תוצאות",
  "",
  "טקסט -> עם חץ.",
  "",
  "> ציטוט",
  "> with English",
  "",
  "[^a]: The note.",
  "",
].join("\n");

/** A small deterministic generator, so a failure names its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function textPositions(doc: ProseMirrorNode): number[] {
  const positions: number[] = [];
  doc.descendants((node, position) => {
    if (!node.isTextblock) return true;
    for (let offset = 0; offset <= node.content.size; offset += 1)
      positions.push(position + 1 + offset);
    return false;
  });
  return positions;
}

function textblocks(doc: ProseMirrorNode): Array<{ node: ProseMirrorNode; position: number }> {
  const blocks: Array<{ node: ProseMirrorNode; position: number }> = [];
  doc.descendants((node, position) => {
    if (node.isTextblock) {
      blocks.push({ node, position });
      return false;
    }
    return true;
  });
  return blocks;
}

function pick<T>(next: () => number, values: ReadonlyArray<T>): T {
  return values[Math.floor(next() * values.length)]!;
}

/** Adds one random edit to `tr`; mixes replace, mark, attribute and markup steps. */
function randomEdit(next: () => number, tr: Transaction): void {
  const doc = tr.doc;
  const kind = Math.floor(next() * 9);
  const positions = textPositions(doc);
  if (positions.length === 0) return;
  switch (kind) {
    case 0: {
      tr.insertText(pick(next, ["a", "ב", " ", "שלום", "Word", "->", "1"]), pick(next, positions));
      return;
    }
    case 1: {
      const block = pick(next, textblocks(doc));
      if (block.node.content.size < 2) return;
      const from = block.position + 1 + Math.floor(next() * (block.node.content.size - 1));
      tr.delete(
        from,
        Math.min(from + 1 + Math.floor(next() * 3), block.position + block.node.nodeSize - 1),
      );
      return;
    }
    case 2: {
      const block = pick(next, textblocks(doc));
      if (block.node.type.name !== "paragraph" || block.node.content.size < 2) return;
      tr.split(block.position + 1 + Math.floor(next() * block.node.content.size));
      return;
    }
    case 3: {
      if (doc.childCount < 3) return;
      const index = Math.floor(next() * doc.childCount);
      let position = 0;
      for (let child = 0; child < index; child += 1) position += doc.child(child).nodeSize;
      tr.delete(position, position + doc.child(index).nodeSize);
      return;
    }
    case 4: {
      // Moves a block: deleted and reinserted as the same node object.
      if (doc.childCount < 3) return;
      const index = Math.floor(next() * doc.childCount);
      let position = 0;
      for (let child = 0; child < index; child += 1) position += doc.child(child).nodeSize;
      const node = doc.child(index);
      tr.delete(position, position + node.nodeSize);
      tr.insert(next() < 0.5 ? 0 : tr.doc.content.size, node);
      return;
    }
    case 5: {
      const block = pick(next, textblocks(doc));
      if (block.node.content.size === 0) return;
      const from = block.position + 1;
      const to = block.position + 1 + block.node.content.size;
      const strong = scientMarkdownSchema.marks.strong!;
      if (next() < 0.5) tr.addMark(from, to, strong.create());
      else tr.removeMark(from, to, strong);
      return;
    }
    case 6: {
      const block = pick(next, textblocks(doc));
      if (block.node.type.name !== "paragraph" && block.node.type.name !== "heading") return;
      tr.setNodeAttribute(block.position, "dir", pick(next, ["rtl", "ltr", null]));
      return;
    }
    case 7: {
      const block = pick(next, textblocks(doc));
      if (block.node.type.name !== "paragraph" && block.node.type.name !== "heading") return;
      tr.setNodeMarkup(block.position, scientMarkdownSchema.nodes.heading, {
        level: 1 + Math.floor(next() * 3),
        dir: null,
      });
      return;
    }
    default: {
      const heading = scientMarkdownSchema.nodes.heading!.create(
        { level: 2 },
        scientMarkdownSchema.text(pick(next, ["כותרת חדשה", "New heading"])),
      );
      let position = 0;
      const index = Math.floor(next() * doc.childCount);
      for (let child = 0; child < index; child += 1) position += doc.child(child).nodeSize;
      tr.insert(position, heading);
    }
  }
}

function decorationKeys(set: DecorationSet): string[] {
  return set
    .find()
    .map(
      (decoration) =>
        `${decoration.from}:${decoration.to}:${JSON.stringify(
          (decoration as unknown as { type: { attrs?: unknown } }).type.attrs ?? null,
        )}`,
    )
    .sort();
}

function referenceKeys(state: EditorState, references: ReturnType<typeof editorResultReferences>) {
  void state;
  return references.map((reference) =>
    JSON.stringify({
      ...reference,
      ...(reference.kind === "table" ? { rows: reference.rows } : {}),
    }),
  );
}

function resultDecorations(state: EditorState): DecorationSet {
  return scientMarkdownResultsPlugin().getState(state)!.decorations;
}

function expectMatchesFreshBuild(state: EditorState, label: string): void {
  expect(decorationKeys(scientMarkdownDirectionDecorations(state)), `${label}: direction`).toEqual(
    decorationKeys(buildScientMarkdownDirectionDecorations(state.doc)),
  );
  expect(scientMarkdownOutlineState(state).items, `${label}: outline`).toEqual(
    buildScientMarkdownOutline(state.doc).items,
  );
  expect(decorationKeys(scientMarkdownListGutterDecorations(state)), `${label}: gutters`).toEqual(
    decorationKeys(buildScientMarkdownListGutters(state.doc)),
  );
  expect(
    referenceKeys(state, scientMarkdownResultReferences(state)),
    `${label}: result references`,
  ).toEqual(referenceKeys(state, editorResultReferences(state.doc)));
  expect(decorationKeys(resultDecorations(state)), `${label}: result decorations`).toEqual(
    decorationKeys(
      resultDecorations(
        EditorState.create({ doc: state.doc, plugins: [scientMarkdownResultsPlugin()] }),
      ),
    ),
  );
}

describe("changed top-level blocks", () => {
  const doc = scientMarkdownParser.parse("First.\n\nSecond.\n\nThird.\n");
  const state = EditorState.create({ doc });
  const second = doc.child(0).nodeSize;

  it("names the block an insertion lands in", () => {
    const tr = state.tr.insertText("x", second + 2);
    expect(changedTopLevelBlocksOf(tr)?.map((block) => block.index)).toEqual([1]);
  });

  it("names the block a mark step changes, though mark steps leave positions alone", () => {
    const tr = state.tr.addMark(
      second + 1,
      second + 3,
      scientMarkdownSchema.marks.strong!.create(),
    );
    let mapped = 0;
    tr.mapping.maps[0]!.forEach(() => (mapped += 1));
    expect(mapped).toBe(0);
    expect(changedTopLevelBlocksOf(tr)?.map((block) => block.index)).toContain(1);
    expect(changedTopLevelBlocksOf(tr)?.map((block) => block.index)).not.toContain(2);
  });

  it("names the block an attribute step changes", () => {
    const tr = state.tr.setNodeAttribute(second + doc.child(1).nodeSize, "dir", "rtl");
    expect(changedTopLevelBlocksOf(tr)?.map((block) => block.index)).toContain(2);
  });

  it("follows mixed steps through later mappings", () => {
    const tr = state.tr
      .addMark(1, 3, scientMarkdownSchema.marks.em!.create())
      .insertText("long insertion ", 1);
    tr.setNodeAttribute(tr.mapping.map(thirdStart(state)), "dir", "ltr");
    const indexes = changedTopLevelBlocksOf(tr)?.map((block) => block.index) ?? [];
    expect(indexes).toContain(0);
    expect(indexes).toContain(2);
  });

  it("gives up on a document attribute step, so callers rebuild", () => {
    const tr = state.tr.setDocAttribute("unknown", 1);
    expect(changedRangesOf(tr.steps, tr.mapping.maps)).toBeNull();
  });

  it("names both neighbours of a deleted block", () => {
    const tr = state.tr.delete(second, second + doc.child(1).nodeSize);
    expect(changedTopLevelBlocksOf(tr)?.map((block) => block.index)).toEqual([0, 1]);
  });
});

function thirdStart(state: EditorState): number {
  return state.doc.child(0).nodeSize + state.doc.child(1).nodeSize;
}

/**
 * A state past its first edit: the source-identity plugin names every parsed block on the first
 * transaction, which touches them all. Projected documents arrive with names already.
 */
function editedState(markdown: string): EditorState {
  const state = EditorState.create({
    doc: scientMarkdownParser.parse(markdown),
    plugins: [...buildScientMarkdownPlugins()],
  });
  return state.apply(state.tr.insertText(" ", state.doc.content.size - 1));
}

function identities(state: EditorState): unknown[] {
  const ids: unknown[] = [];
  state.doc.forEach((node) => ids.push(node.attrs.sourceId));
  return ids;
}

function expectUniqueIdentities(state: EditorState, label: string): void {
  const ids = identities(state);
  expect(
    ids.every((id) => typeof id === "string" && id.length > 0),
    label,
  ).toBe(true);
  expect(new Set(ids).size, label).toBe(ids.length);
}

describe("source identities", () => {
  it("renames the later copy of a duplicated block and keeps the first", () => {
    let state = editedState(FIXTURE);
    const first = state.doc.child(0);
    const before = identities(state);
    state = state.apply(state.tr.insert(state.doc.content.size, first));
    const after = identities(state);
    expect(after.slice(0, -1)).toEqual(before);
    expect(after.at(-1)).not.toBe(before[0]);
    expectUniqueIdentities(state, "duplicated");
    // A copy inserted before the original takes the name in reading order, as before.
    state = state.apply(state.tr.insert(0, state.doc.child(1)));
    expect(identities(state)[0]).toBe(before[1]);
    expectUniqueIdentities(state, "copied ahead");
  });

  it("names a block whose identity was cleared and frees a deleted block's name", () => {
    let state = editedState(FIXTURE);
    const second = state.doc.child(0).nodeSize;
    const removed = state.doc.child(1).attrs.sourceId;
    state = state.apply(
      state.tr.setNodeMarkup(second, undefined, { ...state.doc.child(1).attrs, sourceId: "" }),
    );
    expectUniqueIdentities(state, "cleared");
    state = state.apply(state.tr.delete(second, second + state.doc.child(1).nodeSize));
    const renamed = state.doc.child(0).copy(state.doc.child(0).content);
    state = state.apply(
      state.tr.insert(
        state.doc.content.size,
        renamed.type.create({ ...renamed.attrs, sourceId: removed }, renamed.content),
      ),
    );
    expect(identities(state).at(-1)).toBe(removed);
    expectUniqueIdentities(state, "reused");
  });

  it("recounts when a state branches off an older one", () => {
    const base = editedState(FIXTURE);
    const first = base.doc.child(0);
    const forward = base.apply(base.tr.insertText("x", 2));
    const branch = base.apply(base.tr.insert(base.doc.content.size, first));
    expectUniqueIdentities(forward, "forward");
    expectUniqueIdentities(branch, "branch");
    const again = forward.apply(forward.tr.insert(forward.doc.content.size, forward.doc.child(0)));
    expectUniqueIdentities(again, "forward again");
  });
});

describe("incremental presentation", () => {
  it("matches a fresh build after each of many random edits", () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const next = random(seed);
      let state = EditorState.create({
        doc: scientMarkdownParser.parse(FIXTURE),
        plugins: [...buildScientMarkdownPlugins()],
      });
      expectMatchesFreshBuild(state, `seed ${seed} start`);
      for (let step = 0; step < 60; step += 1) {
        const tr = state.tr;
        const edits = next() < 0.25 ? 2 + Math.floor(next() * 3) : 1;
        for (let edit = 0; edit < edits; edit += 1) randomEdit(next, tr);
        if (!tr.docChanged) continue;
        state = state.apply(tr);
        expectMatchesFreshBuild(state, `seed ${seed} step ${step}`);
        expectUniqueIdentities(state, `seed ${seed} step ${step}`);
      }
    }
  });

  it("keeps the outline array when an edit leaves headings alone", () => {
    let state = editedState(FIXTURE);
    const before = scientMarkdownOutlineState(state).items;
    const last = state.doc.lastChild!;
    const end = state.doc.content.size - last.nodeSize;
    state = state.apply(state.tr.insertText("x", end + 2));
    expect(scientMarkdownOutlineState(state).items).toBe(before);
  });

  it("updates nested section directions after earlier text moves them, including on a branch", () => {
    const base = editedState(
      ["English introduction ".repeat(20), "# Parent", "## Child", "abc", "# Next", "English"].join(
        "\n\n",
      ),
    );
    const moved = base.apply(base.tr.insertText("longer ", 2));
    const builds = scientMarkdownDirectionFullBuilds();
    const edit = (state: EditorState, text: string) => {
      const start = state.doc.resolve(0).posAtIndex(3) + 1;
      return state.apply(state.tr.insertText(text, start, start + state.doc.child(3).content.size));
    };
    const rtl = edit(moved, "שלום");
    const branch = edit(moved, "xyz");
    const restored = edit(rtl, "abc");
    expect(scientMarkdownDirectionFullBuilds()).toBe(builds);
    expectMatchesFreshBuild(rtl, "both enclosing headings follow the Hebrew body");
    expectMatchesFreshBuild(branch, "an edit branching from the English body");
    expectMatchesFreshBuild(restored, "both enclosing headings return to English");
  });

  it("does not rebuild every block when a heading is retyped", () => {
    let state = editedState(FIXTURE);
    let heading = -1;
    state.doc.forEach((node, position) => {
      if (node.type.name === "heading" && node.textContent === "תוצאות") heading = position;
    });
    const builds = scientMarkdownDirectionFullBuilds();
    // Retyping a heading replaces its node; before, that counted as a direction change and
    // rebuilt every block. Several steps in one transaction (footnote rebinding) also stay local.
    state = state.apply(state.tr.insertText("א", heading + 2));
    state = state.apply(state.tr.insertText("ב", heading + 2).insertText("ג", 2));
    expect(scientMarkdownDirectionFullBuilds()).toBe(builds);
    expectMatchesFreshBuild(state, "heading retyped");
  });

  it("keeps result references and their array when an unrelated block changes", () => {
    let state = editedState(FIXTURE);
    const before = scientMarkdownResultReferences(state);
    expect(before.map((reference) => reference.kind)).toEqual(["table", "value"]);
    const last = state.doc.lastChild!;
    state = state.apply(state.tr.insertText("x", state.doc.content.size - last.nodeSize + 2));
    expect(scientMarkdownResultReferences(state)).toBe(before);
  });

  it("re-reads a table caption's rows when only the table changes", () => {
    let state = editedState(FIXTURE);
    let cell = -1;
    state.doc.descendants((node, position) => {
      if (cell < 0 && node.isText && node.text === "value") cell = position;
      return cell < 0;
    });
    state = state.apply(state.tr.insertText("Z", cell));
    const table = scientMarkdownResultReferences(state).find(
      (reference) => reference.kind === "table",
    );
    expect(table?.kind === "table" ? table.rows.at(-1) : null).toEqual(["ערך", "Zvalue"]);
    expectMatchesFreshBuild(state, "table cell typed");
  });

  it("keeps result decorations right as references move, change and go", () => {
    const value = (index: number) =>
      `We found [${index}](scient-result:${RESULT}/values.json#/n${index}) patients.`;
    let state = editedState(
      [FIXTURE, ...Array.from({ length: 6 }, (_, index) => value(index))].join("\n\n"),
    );
    expect(resultDecorations(state).find()).toHaveLength(8);
    // Typing above every reference moves them all.
    state = state.apply(state.tr.insertText("Moved ", 2));
    expectMatchesFreshBuild(state, "typed above");
    const values: number[] = [];
    state.doc.descendants((node, position) => {
      if (node.type.name === "result_value") values.push(position);
    });
    // Typing beside a reference reads its paragraph again; deleting one drops its decoration.
    state = state.apply(state.tr.insertText("about ", values.at(-1)!));
    expectMatchesFreshBuild(state, "typed beside");
    state = state.apply(state.tr.delete(values.at(-2)!, values.at(-2)! + 1));
    expectMatchesFreshBuild(state, "reference deleted");
    expect(resultDecorations(state).find()).toHaveLength(7);
    const atom = scientMarkdownSchema.nodes.result_value!.create({
      target: `scient-result:${RESULT}/values.json#/added`,
      text: "42",
    });
    state = state.apply(state.tr.insert(2, atom));
    expectMatchesFreshBuild(state, "reference added");
    expect(resultDecorations(state).find()).toHaveLength(8);
  });

  it("selects pinned blocks for the selection ends", () => {
    let state = EditorState.create({
      doc: scientMarkdownParser.parse("One.\n\nTwo.\n\nThree.\n"),
      plugins: [...buildScientMarkdownPlugins()],
    });
    const second = state.doc.child(0).nodeSize;
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, second + 2)));
    const pinned = state.plugins
      .map((plugin) => plugin.props.decorations?.call(plugin, state))
      .filter((set): set is DecorationSet => !!set && "find" in set)
      .flatMap((set) => set.find())
      .filter((decoration) =>
        JSON.stringify(
          (decoration as unknown as { type: { attrs?: unknown } }).type.attrs,
        ).includes("is-scient-pinned"),
      );
    expect(pinned.map((decoration) => decoration.from)).toEqual([second]);
  });
});
