import { savedProjectHistory } from "./scientTeX/inkProjectHistory";
import { historyFixture } from "./inkMultiOwnerFixture";
import { expect, it } from "vite-plus/test";
import { createInkSession } from "./scientTeX/inkDocument";
import { rangeFixture } from "./scientTeXRangeFixture";
import { latexOwnedSourcePatch } from "./latexSourceEditPlan";

const declarations = "\\newcount\\rownum\r\n";
const loop =
  "\\rownum=0\\loop\\advance\\rownum by 1\r\n" +
  "Row \\the\\rownum.\\par\r\n\\ifnum\\rownum<3\\repeat";
const gap = "\r\n\r\n";
const body = ["Head.", loop, "Tail."].join(gap);

function open(text = body, preamble = declarations) {
  const f = rangeFixture(text, preamble);
  const offsets: number[] = [];
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: (at) => offsets.push(at),
  });
  const { paper } = session;
  const generated = () =>
    Array.from({ length: paper.length }, (_, i) => i).filter(
      (i) => paper.block(i).generatedInvocation,
    );
  return { ...f, session, paper, offsets, generated };
}

it("displays the expanded rows and reveals one physical template at every occurrence", () => {
  const f = open();
  const { session, paper } = f;
  expect(f.doc.generated).toBeDefined();
  expect(session.canOpen).toBe(true);
  const from = f.initial.indexOf(loop);
  expect(f.generated()).toEqual([1, 2, 3]);
  expect(session.blockForOffset(from + loop.indexOf("Row"))).toBe(1);
  for (const block of f.generated()) {
    expect(paper.block(block).fields).toHaveLength(0);
    expect(JSON.stringify(paper.block(block).tree)).toContain("Row " + block);
    expect(session.blockSource(block)).toMatchObject({
      from,
      to: from + loop.length,
      source: loop,
    });
    expect(session.offsetOfPoint({ block, field: 0, caret: 1 })).toEqual({
      from,
      to: from + loop.length,
    });
    paper.reveal!(block);
  }
  expect(f.offsets).toEqual([from, from, from]);
  expect(session.offsetOfBlock(4)).toBe(f.initial.indexOf("Tail."));
  expect(f.writes).toHaveLength(0);
});

it("changes the loop count and template through any occurrence without materializing its rows", () => {
  const f = open();
  const { session, paper } = f;
  const original = session.current();
  expect(session.editBlockSource(0, "Edited head.", original)).toBe(true);
  const updated = loop.replace("Row", "Item").replace("<3", "<2");
  expect(session.editInvocation(2, updated, original)).toBe(false);
  expect(session.editInvocation(2, updated, session.current())).toBe(true);
  const edited = f.initial.replace("Head.", "Edited head.").replace(loop, updated);
  expect(f.read().document.source).toBe(edited);
  expect(f.generated()).toEqual([1, 2]);
  expect(session.blockSource(2)?.source).toBe(updated);
  expect(session.offsetOfBlock(3)).toBe(edited.indexOf("Tail."));
  expect(session.editBlockSource(3, "Edited tail.", session.current())).toBe(true);
  const final = edited.replace("Tail.", "Edited tail.");
  expect(session.current().source).toBe(final);
  for (let i = 0; i < 3; ++i) expect(paper.history(false)).toBe(true);
  expect(session.current().source).toBe(f.initial);
  expect(f.generated()).toHaveLength(3);
  for (let i = 0; i < 3; ++i) expect(paper.history(true)).toBe(true);
  expect(session.current().source).toBe(final);
  expect(f.generated()).toHaveLength(2);
});

it("deletes and restores a loop as one physical change, even after reopening", () => {
  const { initial } = rangeFixture(body, declarations);
  using f = historyFixture(initial);
  const from = initial.indexOf(loop);
  const patch = latexOwnedSourcePatch(initial, from, from + loop.length, "")!;
  expect(f.session.editSource({ source: initial, patches: [patch] }, f.session.current())).toBe(
    true,
  );
  expect(f.session.projection().generated).toBeUndefined();
  expect(f.root.getSnapshot().draftSource).toBe(initial.replace(loop, ""));
  expect(f.session.paper.history(false)).toBe(true);
  expect(f.session.paper.block(2).generatedInvocation).toBeTruthy();
  expect(f.root.getSnapshot().draftSource).toBe(initial);
  const { undo, redo } = savedProjectHistory(f.session, [f.root]);
  using next = historyFixture(initial);
  expect(next.session.restoreProjectHistory(next.identity(), undo, redo)).toBe(true);
  expect(next.session.paper.history(true)).toBe(true);
  expect(next.root.getSnapshot().draftSource).toBe(initial.replace(loop, ""));
  expect(next.session.paper.history(false)).toBe(true);
  expect(next.root.getSnapshot().draftSource).toBe(initial);
});

it("keeps physical text outside a loop sharing a paragraph out of the drawer selection", () => {
  const inline = loop.replace("\\par\r\n", " ");
  const f = open("Prefix " + inline + " suffix." + gap + "Tail.");
  const from = f.initial.indexOf(inline);
  expect(f.generated()).toHaveLength(1);
  expect(f.session.blockSource(0)).toMatchObject({
    source: inline,
    from,
    to: from + inline.length,
  });
  expect(f.session.offsetOfBlock(1)).toBe(f.initial.indexOf("Tail."));
  expect(f.session.editInvocation(0, "Replacement", f.session.current())).toBe(true);
  expect(f.session.current().source).toBe(f.initial.replace(inline, "Replacement"));
  expect(f.paper.history(false)).toBe(true);
  expect(f.session.current().source).toBe(f.initial);
});

it("keeps independent registers and source offsets separate across structural edits", () => {
  const second = loop.replaceAll("rownum", "other").replace("Row", "Item").replace("<3", "<2");
  const f = open(
    ["Head.", loop, "Between.", second, "Tail."].join(gap),
    declarations + "\\newcount\\other\r\n",
  );
  expect(f.generated()).toEqual([1, 2, 3, 5, 6]);
  expect(JSON.stringify(f.paper.block(6).tree)).toContain("Item 2");
  expect(f.session.blockForOffset(f.initial.indexOf(second) + 5)).toBe(5);
  expect(f.session.blockSource(6)?.source).toBe(second);
  const shorter = loop.replace("<3", "<1");
  expect(f.session.editInvocation(2, shorter, f.session.current())).toBe(true);
  const edited = f.initial.replace(loop, shorter);
  expect(f.session.current().source).toBe(edited);
  expect(f.generated()).toEqual([1, 3, 4]);
  expect(f.session.blockSource(4)).toMatchObject({ from: edited.indexOf(second), source: second });
  expect(f.session.offsetOfBlock(5)).toBe(edited.indexOf("Tail."));
  expect(f.paper.history(false)).toBe(true);
  expect(f.session.current().source).toBe(f.initial);
  expect(f.paper.history(true)).toBe(true);
  expect(f.session.current().source).toBe(edited);
});

it.each([
  loop.replace("Row", "% \\repeat\r\nRow").replace("<3", "<\\limit"),
  "\\ExplSyntaxOn" + gap + "\\int_step_inline:nn { 3 } { #1 }" + gap + "\\ExplSyntaxOff",
  "\\foreach \\x in {one,two} {\\textbf{\\x}\\par}",
  "\\directlua{tex.print('example')}",
])("edits a complete unsupported invocation without exposing inner fields for %s", (program) => {
  const f = open(["Before.", program, "After."].join(gap));
  const from = f.initial.indexOf(program);
  expect(f.generated()).toEqual([1]);
  expect(f.paper.block(1).protectedBlock).toBeDefined();
  expect(f.paper.block(1).fields).toHaveLength(0);
  expect(f.session.blockSource(1)).toMatchObject({
    from,
    to: from + program.length,
    source: program,
  });
  expect(f.session.editInvocation(1, loop, f.session.current())).toBe(true);
  expect(f.generated()).toEqual([1, 2, 3]);
  expect(f.session.current().source).toBe(f.initial.replace(program, loop));
  expect(f.paper.history(false)).toBe(true);
  expect(f.session.current().source).toBe(f.initial);
  expect(f.session.offsetOfBlock(2)).toBe(f.initial.indexOf("After."));
});

it("keeps a shared register source-only and ignores literal, commented or incomplete programs", () => {
  const shared = open([loop, "Final value: \\the\\rownum."].join(gap));
  expect(shared.paper.block(0).protectedBlock).toBeDefined();
  expect(shared.session.blockSource(0)?.source).toBe(loop);
  const literal = "\\begin{verbatim}\r\n" + loop + "\r\n\\end{verbatim}";
  const f = open([literal, "% \\loop \\repeat", "\\loop incomplete", "Tail."].join(gap));
  expect(f.generated()).toEqual([]);
  expect(f.session.blockSource(f.paper.length - 1)?.source).toBe("Tail.");
});
