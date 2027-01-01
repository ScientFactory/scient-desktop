import type { StoryScope } from "@docx-editor.dev/core/store";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { citationXml, runXml } from "../testPeers.ts";
import { openWord } from "../word/open.ts";
import type { Change } from "./change.ts";
import { OrderedSession } from "./session.ts";
import { elements, lettersIn, pair } from "./testRoom.ts";
import { HOLD_MS, PAUSE_MS } from "./turn.ts";
import type { TurnAnswer } from "./turns.ts";

const BODY: StoryScope = { kind: "body" };
type Ops = Parameters<OrderedSession["gateOperations"]>[0];

/** Ben's editor, in a session as the page has it. Ada's window is at the server already. */
function attached(lines?: ReadonlyArray<string>) {
  const { server, a, b } = pair(lines);
  b.window.destroy();
  const sent: Change[] = [];
  const said: TurnAnswer[] = [];
  const session: OrderedSession = new OrderedSession({
    documentId: "d",
    identity: { actorId: b.by, name: "Ben" },
    opening: openWord(server.file),
    log: [],
    send: (change) => sent.push(change),
    say: (answer) => {
      said.push(answer);
      go();
      server.room.turns.hear(b.by, answer);
    },
    tell: () => {},
    onDrafts: () => {},
  });
  let seen = server.room.log.length;
  /** What Ben sent goes to the server, and what it says comes to him. */
  const go = () => {
    for (const change of sent.splice(0)) server.room.submit(change, b.by);
    const news = server.room.log.slice(seen);
    seen += news.length;
    if (news.length > 0) session.receive(news);
  };
  b.hear = (word) => {
    go();
    session.hearTurn(word);
  };
  const detach = session.attach(b.port);
  session.hear(a.by, { by: a.by, name: "Ada" });
  /** Ada writes, and goes on writing: whoever wants the turn hears that. */
  const ada = (act: () => void) => {
    a.take();
    const { hear } = a;
    a.hear = (word) =>
      "give" in word ? server.room.turns.hear(a.by, { busy: true }) : hear.call(a, word);
    act();
    a.push();
    go();
  };
  const gate = (...ops: Ops) => session.gateOperations(ops, BODY);
  /** Ben's editor does this if it may. */
  const does = (...ops: Ops) => {
    if (gate(...ops) !== null) return false;
    b.store.transact(BODY, (context) => ops.forEach((op) => void context.apply(op)), {
      actorId: b.by,
    });
    session.flushPendingJournals();
    return true;
  };
  const insert = (at: number, text: string, offset: number) =>
    ({ op: "insertText", paragraphId: b.place(at), text, offset }) as const;
  const erase = (at: number, start: number, end: number) =>
    ({ op: "deleteText", paragraphId: b.place(at), start, end }) as const;
  const select = (at: number, start: number, end = start) => {
    const { paragraphId } = b.port.paragraphs()[at]!;
    session.setLocalSelection({
      anchor: { paragraphId: paragraphId!, offset: start },
      head: { paragraphId: paragraphId!, offset: end },
    });
  };
  const drafts = () => session.window!.drafts.map(({ text }) => text);
  const take = () => session.turn.do({ run: () => {} });
  const all = { server, a, b, ada, session, detach, sent, said, go, gate, does, take };
  return { ...all, insert, erase, select, drafts };
}
const next = () => Promise.resolve();

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("keeps the turn during a drag, then lets a waiting agent write after the drop", () => {
  const { session, b, server } = attached();
  const anchor = { paragraphId: b.place(0), offset: 0 };
  const selection = { anchor, head: { ...anchor, offset: 2 } };
  const drag = session.scientTextDrag(b.pkg, selection);
  expect(session.turn.isMine).toBe(false);
  drag.begin();
  server.room.turns.hear(server.room.name("agent", true), { ask: { patient: true } });
  vi.advanceTimersByTime(1500);
  expect(session.turn.isMine).toBe(true);
  drag.end();
  const span = { start: anchor, end: selection.head, split: false, drop: { ...anchor, offset: 5 } };
  expect(drag.problem(b.pkg, selection, span, false, false)).toBeNull();
  expect(drag.problem(b.pkg, { ...selection, head: anchor }, span, false, false)).toContain(
    "changed",
  );
  expect(drag.problem(openWord(server.file), selection, span, false, false)).toContain("changed");
  vi.advanceTimersByTime(100);
  expect(session.turn.isMine).toBe(true);
  vi.advanceTimersByTime(PAUSE_MS);
  expect(session.turn.isMine).toBe(false);
});

const marker = (id: number) => `<w:bookmarkStart w:id="${id}" w:name="_Toc1"/>`;
const stop = (id: number) => `<w:bookmarkEnd w:id="${id}"/>`;
const line = runXml("Study");
it.each([
  ["hidden bookmark", "<w:p>" + marker(1) + line + "</w:p>" + stop(1)],
  ["section break", "<w:p><w:pPr><w:sectPr/></w:pPr>" + line + "</w:p>"],
  ["citation", "<w:p>" + runXml("See ") + citationXml("(1)") + "</w:p>"],
] as const)("protects the selected %s on a paragraph move", (reason, source) => {
  const { session, b, take } = attached([source, "Next", "End"]);
  take();
  const start = { paragraphId: b.place(0), offset: 0 };
  const selection = { anchor: start, head: { ...start, offset: 5 } };
  const span = {
    start,
    end: { paragraphId: b.place(1), offset: 0 },
    drop: { paragraphId: b.place(2), offset: 0 },
    split: false,
  };
  const drag = session.scientTextDrag(b.pkg, selection);
  expect(drag.problem(b.pkg, selection, span, false, false)).toContain(reason);
});

it("keeps a pending word separate at both ends of a cut, including a paragraph join", () => {
  const pending = (text: string, id: number) =>
    `<w:ins w:id="${id}" w:author="Ada">${runXml(text)}</w:ins>`;
  const { session, b, take } = attached([
    "<w:p>" + runXml("Alpha ") + pending("ted", 1) + runXml(" tail") + "</w:p>",
    "One. Dose was 50 mg. Three.",
    "<w:p>" + runXml("Intro. ") + pending("Ada added this.", 2) + "</w:p>",
    "<w:p>" + runXml("Table ") + citationXml("2") + pending("a", 3) + runXml(" shows") + "</w:p>",
    '<w:p><w:del w:id="4" w:author="Ada"><w:r><w:delText>old</w:delText></w:r></w:del></w:p>',
  ]);
  take();
  const at = (i: number, offset: number) => ({ paragraphId: b.place(i), offset });
  const check = (
    start: ReturnType<typeof at>,
    end: typeof start,
    drop: typeof start,
    { copy = false, suggest = false } = {},
  ) => {
    const selection = { anchor: start, head: end };
    const drag = session.scientTextDrag(b.pkg, selection);
    return drag.problem(b.pkg, selection, { start, end, drop, split: false }, copy, suggest);
  };
  expect(check(at(0, 2), at(0, 6), at(1, 0))).toContain("pending change");
  expect(check(at(1, 5), at(1, 21), at(2, 22))).toContain("pending change");
  expect(check(at(1, 3), at(2, 7), at(0, 0))).toContain("pending change");
  // The visible field result and the suffix are a single word.
  expect(check(at(1, 5), at(1, 9), at(3, 6))).toContain("pending change");
  // An ordinary copy can carry a deletion. A new suggestion cannot nest it.
  expect(check(at(4, 0), at(4, 3), at(1, 0), { copy: true })).toBeNull();
  expect(check(at(4, 0), at(4, 3), at(1, 0), { copy: true, suggest: true })).toContain(
    "pending change",
  );
  // A blank left in the file still separates the cut from Ada's insertion.
  expect(check(at(0, 2), at(0, 5), at(1, 0))).toBeNull();
});

const named = (text: string) =>
  '<w:bookmarkStart w:id="1" w:name="Study"/>' +
  (text && runXml(text)) +
  '<w:bookmarkEnd w:id="1"/>';
const inserted = (text: string) => `<w:ins w:id="1" w:author="Ada">${runXml(text)}</w:ins>`;
const moved = (part: "From" | "To", id: number) =>
  `<w:move${part}RangeStart w:id="${id}" w:author="Ada" w:name="move1"/>` +
  `<w:move${part} w:id="${id + 1}" w:author="Ada">${runXml("old")}</w:move${part}>` +
  `<w:move${part}RangeEnd w:id="${id}"/>`;
const cited = runXml("number ") + citationXml("(1)") + runXml(" ");
const target = runXml("Move here Z");
// The places are what the editor says when the words are dragged in Chromium.
// WordCards.browser.test.tsx has one drag for each kind of place, and the refusals with a comment.
it.each([
  {
    what: "part of a bookmark",
    source: named("number") + runXml(" "),
    from: 3,
    says: "entire bookmark",
  },
  {
    what: "a copied point bookmark",
    source: runXml("number") + named("") + runXml(" "),
    copy: true,
    says: "Copying this text would move a bookmark",
  },
  {
    what: "a suggested move of a bookmark",
    source: named("number") + runXml(" "),
    end: 9,
    suggest: true,
    says: "Rejecting this move would remove a bookmark",
  },
  {
    what: "a word with a suggested suffix",
    source: runXml("number") + inserted("ed") + runXml(" "),
    suggest: true,
    says: "pending change",
  },
  {
    what: "part of a suggested word",
    source: inserted("numbers") + runXml(" "),
    says: "pending change",
  },
  {
    what: "a drop against a suggested suffix",
    source: runXml("number "),
    end: 9,
    onto: runXml("Move here") + inserted("Z"),
    drop: 9,
    says: "pending change",
  },
  {
    what: "a copy onto the end of a replacement",
    source: runXml("number "),
    to: 9,
    end: 9,
    onto:
      runXml("Move here ") +
      '<w:del w:id="2" w:author="Ada"><w:r><w:delText>5</w:delText></w:r></w:del>' +
      inserted("50") +
      runXml(" mg"),
    drop: 13,
    copy: true,
    says: "pending change",
  },
  {
    what: "a citation beside a tracked move",
    source: cited + runXml("before ") + moved("From", 5) + runXml(" and ") + moved("To", 7),
    to: 11,
    end: 11,
    suggest: true,
    says: "tracked move",
  },
  {
    what: "a bookmark into a link",
    source: named("number") + runXml(" "),
    end: 9,
    onto: runXml("Move ") + `<w:hyperlink w:anchor="Study">${runXml("here Z")}</w:hyperlink>`,
    says: "Drop outside",
  },
  {
    what: "a note into a link",
    source: runXml("number") + '<w:r><w:footnoteReference w:id="1"/></w:r>' + runXml(" "),
    to: 9,
    end: 9,
    onto: runXml("Move ") + `<w:hyperlink w:anchor="Study">${runXml("here Z")}</w:hyperlink>`,
    says: "Drop outside",
  },
  {
    what: "a citation into a content control",
    source: cited,
    to: 11,
    end: 11,
    onto:
      runXml("Move ") + `<w:sdt><w:sdtPr/><w:sdtContent>${runXml("here Z")}</w:sdtContent></w:sdt>`,
    says: "Drop outside",
  },
])(
  "refuses to drag $what",
  ({
    source,
    onto = target,
    from = 2,
    to = 8,
    end = 8,
    drop = 10,
    copy = false,
    suggest = false,
    says,
  }) => {
    const { session, b, take } = attached([
      `<w:p>${runXml("A ")}${source}${runXml("to review")}</w:p>`,
      "Dose 50",
      `<w:p>${onto}</w:p>`,
    ]);
    take();
    const at = (i: number, offset: number) => ({ paragraphId: b.place(i), offset });
    const selection = { anchor: at(0, from), head: at(0, to) };
    const span = { start: at(0, from), end: at(0, end), drop: at(2, drop), split: false };
    const drag = session.scientTextDrag(b.pkg, selection);
    expect(drag.problem(b.pkg, selection, span, copy, suggest, true)).toContain(says);
  },
);

it("protects the middle of a bibliography and keeps nearby text draggable", () => {
  const field = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const { session, b, take } = attached([
    "Intro",
    `<w:p>${field("begin")}<w:r><w:instrText> ADDIN ZOTERO_BIBL {} </w:instrText></w:r>${field("separate")}${runXml("First")}</w:p>`,
    "Middle",
    `<w:p>${runXml("Last")}${field("end")}</w:p>`,
    "Outro",
  ]);
  take();
  const check = (from: number, to: number, target: number) => {
    const start = { paragraphId: b.place(from), offset: 0 };
    const end = { paragraphId: b.place(to), offset: 4 };
    const drop = { paragraphId: b.place(target), offset: 1 };
    const selection = { anchor: start, head: end };
    const drag = session.scientTextDrag(b.pkg, selection);
    return drag.problem(b.pkg, selection, { start, end, drop, split: false }, false, false, true);
  };
  expect(check(1, 3, 4)).toContain("field");
  expect(check(2, 2, 0)).toContain("field");
  expect(check(0, 0, 2)).toContain("field");
  expect(check(0, 0, 4)).toBeNull();
});

it("checks every duplicate bookmark but leaves unrelated text draggable", () => {
  const { session, b, take } = attached(
    [1, 2].map((id) => "<w:p>" + marker(id) + line + stop(id) + "</w:p>").concat("Other text"),
  );
  take();
  const drop = { paragraphId: b.place(2), offset: 9 };
  const check = (at: number) => {
    const start = { paragraphId: b.place(at), offset: 0 };
    const end = { ...start, offset: 5 };
    const selection = { anchor: start, head: end };
    const drag = session.scientTextDrag(b.pkg, selection);
    return drag.problem(b.pkg, selection, { start, end, drop, split: false }, false, false);
  };
  expect(check(1)).toContain("duplicate");
  expect(check(2)).toBeNull();
});

it("lets nothing in without the turn, and everything with it", () => {
  const { session, does, gate, erase, take, insert, b, go, server } = attached();
  // Nobody asked for this one.
  expect(gate()).not.toBe(null);
  expect(gate(erase(0, 0, 1))).not.toBe(null);
  take();
  expect([session.turn.number, gate(), does(insert(0, "X", 0))]).toEqual([1, null, true]);
  go();
  expect([b.texts[0], server.taken.length]).toEqual(["X10 mg", 1]);
  expect(session.window!.pending).toEqual([]);
});

it("gives the turn away after a pause, with everything that was typed before", () => {
  const { session, does, insert, take, a, said } = attached();
  take();
  session.turn.touch();
  does(insert(0, "X", 0));
  a.take();
  expect(a.turn).toBe(null);
  vi.advanceTimersByTime(PAUSE_MS);
  a.take();
  expect([a.turn !== null, a.texts[0], session.turn.number]).toEqual([true, "X10 mg", null]);
  expect(said.at(-1)).toEqual({ gave: 1 });
});

it("writes beside the paragraph while someone else types, and in it when they paused", async () => {
  const { ada, a, gate, does, insert, drafts, take, session } = attached();
  ada(() => a.type(0, "X"));
  expect(gate(insert(0, "Y", 0))).not.toBe(null);
  expect(drafts()).toEqual(["YX10 mg"]);
  await next();
  // They go on in the draft, also when the turn comes meanwhile.
  const { hear } = Object.getPrototypeOf(a) as typeof a;
  a.hear = hear;
  take();
  expect(session.turn.number).not.toBe(null);
  gate(insert(0, "Z", 0));
  expect(drafts()).toEqual(["YZX10 mg"]);
  vi.advanceTimersByTime(PAUSE_MS + 1);
  expect(does(insert(0, "W", 0))).toBe(true);
});

it("writes the whole of an edit in one draft, also when the same letter comes twice", async () => {
  const { ada, a, gate, insert, erase, drafts, b } = attached(["10 mg", "B"]);
  ada(() => a.type(0, "X"));
  expect(gate(erase(0, 1, 3), insert(0, "30", 1))).not.toBe(null);
  expect(drafts()).toEqual(["X30 mg"]);
  // The editor asks again in the same moment; a later key is another.
  gate(erase(0, 1, 3), insert(0, "30", 1));
  expect(drafts()).toEqual(["X30 mg"]);
  await next();
  gate(erase(0, 1, 3), insert(0, "0", 1));
  expect(drafts()).toEqual(["X300 mg"]);
  await next();
  gate(erase(0, 1, 3));
  expect(drafts()).toEqual(["X30 mg"]);
  expect(b.texts[0]).toBe("X10 mg");

  // English in a Hebrew line comes with its language first, and then without.
  const mixed = attached(["שלום לך", "B"]);
  mixed.ada(() => mixed.a.type(0, "X"));
  const look = { op: "setRunProperties", paragraphId: mixed.b.place(0) } as const;
  for (const letter of ["m", "g", "!"]) {
    const spoken = { ...look, start: 5, end: 6, properties: [{ localName: "noProof" }] };
    mixed.gate(mixed.insert(0, letter, 5), spoken);
    mixed.gate(mixed.insert(0, letter, 5));
    await next();
  }
  expect(mixed.drafts()).toEqual(["Xשלוםmg! לך"]);

  // After a word from an input method the editor moves on, though the word did not go in.
  const composed = attached(["10 mg", "B"]);
  composed.ada(() => composed.a.type(0, "X"));
  composed.select(0, 2);
  composed.gate(composed.insert(0, "ab", 2));
  await next();
  composed.select(0, 4);
  composed.gate(composed.insert(0, " ", 4));
  await next();
  composed.select(0, 1);
  composed.gate(composed.insert(0, "y", 1));
  expect(composed.drafts()).toEqual(["X1ab 0 mg", "Xy10 mg"]);
});

it("goes on in a draft with Enter and Backspace as the page would", async () => {
  const { ada, a, gate, insert, erase, select, drafts, b } = attached();
  ada(() => a.type(0, "X"));
  select(0, 3);
  for (const op of [
    insert(0, "0", 3),
    insert(0, "5", 3),
    erase(0, 2, 3),
    { op: "splitParagraph", paragraphId: b.place(0), offset: 3 } as const,
    insert(0, "or", 3),
  ]) {
    gate(op);
    await next();
  }
  expect(drafts()).toEqual(["X100", "or mg"]);
});

it("goes on in a draft when others' letters move the cursor along", async () => {
  const { ada, a, gate, insert, select, drafts, session } = attached(["10 mg", "B"]);
  ada(() => a.type(0, "X"));
  select(0, 3);
  gate(insert(0, "a", 3));
  await next();
  ada(() => a.type(0, "Y"));
  expect(session.remoteSelectionMove()?.to.head.offset).toBe(4);
  select(0, 4);
  gate(insert(0, "b", 4));
  expect(drafts()).toEqual(["X10ab mg"]);
  await next();
  select(0, 3);
  gate(insert(0, "c", 3));
  expect(drafts()).toEqual(["X10ab mg", "YX1c0 mg"]);
});

it("follows the cursor's letters into another paragraph, or loses it", () => {
  const { a, ada, session, select } = attached(["one", "two three", "end"]);
  const seen = () => session.remoteSelectionMove()?.to.head;
  select(1, 6);
  ada(() => a.split(1, 4));
  expect(seen()?.offset).toBe(2);
  ada(() => a.join(1));
  expect(seen()?.offset).toBe(6);
  ada(() => a.join(0));
  expect(seen()?.offset).toBe(9);
  // Rather than beside the same letters in another paragraph.
  const same = attached(["10", "foo", "case 10"]);
  same.select(0, 1);
  same.ada(() => same.a.op({ op: "deleteBlock", blockId: same.a.place(0) }));
  expect(same.session.remoteSelectionMove()).toBe(null);
});

it("keeps what was typed while the line was broken, or puts it in if nothing changed", () => {
  for (const changes of [false, true]) {
    const { server, a, b, session, sent, does, insert, take, drafts, go } = attached();
    take();
    session.lost();
    server.room.turns.leave(b.by);
    does(insert(0, "X", 0));
    const lost = sent.splice(0);
    expect(lost).toHaveLength(1);
    if (changes) {
      a.hear({ turn: 0 });
      a.turn = null;
      server.room.turns.hear(a.by, { ask: { patient: false } });
      server.clock += 5000;
      server.room.turns.tick();
      a.type(1, "A");
      a.push();
    }
    go();
    session.back();
    go();
    expect([server.taken.length, drafts()]).toEqual([1, changes ? ["X10 mg"] : []]);
    expect(b.texts).toEqual(changes ? ["10 mg", "AB"] : ["X10 mg", "B"]);
  }
});

it("goes on where it was when the editor lets go of it and takes it up again", () => {
  const { a, b, session, detach, sent, does, insert, take, go } = attached();
  take();
  does(insert(0, "X", 0));
  go();
  detach();
  vi.advanceTimersByTime(PAUSE_MS);
  a.type(1, "A");
  a.push();
  go();
  session.attach(b.port);
  expect(b.texts).toEqual(["X10 mg", "AB"]);
  take();
  does(insert(0, "Y", 0));
  expect(sent).toHaveLength(1);
  go();
  expect([b.texts[0], session.window!.pending]).toEqual(["YX10 mg", []]);
});

it("does what has to wait at the next pause, without the letters beside it", () => {
  const { ada, a, session, take, said } = attached();
  ada(() => a.type(0, "X"));
  const did: string[] = [];
  session.turn.do({ run: (isLate) => did.push(`command ${isLate}`) });
  session.turn.do({ run: () => did.push("in"), beside: () => did.push("beside") });
  vi.advanceTimersByTime(HOLD_MS);
  expect(did).toEqual(["beside"]);
  expect(said.at(-1)).toEqual({ ask: { patient: true } });
  const { hear } = Object.getPrototypeOf(a) as typeof a;
  a.hear = hear;
  take();
  expect(did).toEqual(["beside", "command true"]);
});

it("waits with a comment on another's suggestion until all of it is typed", async () => {
  const { server, a, b, session, drafts, gate, insert, select, take, go } = attached([
    "10 mg",
    "B",
  ]);
  a.propose(0, 0, 2, "20");
  a.push();
  go();
  const revision = { author: "Ben", date: "2026-12-24T12:00:00Z" };
  take();
  select(0, 2, 4);
  const [paragraphId, taken] = [b.place(0), server.taken.length];
  const ops = [
    { op: "deleteText", paragraphId, start: 2, end: 4, revision },
    { op: "insertText", paragraphId, offset: 4, text: "3", revision },
  ] as const;
  expect(gate(...ops)).toBe(null);
  b.store.transact(BODY, (context) => ops.forEach((op) => void context.apply(op)), {
    actorId: b.by,
  });
  session.flushPendingJournals();
  expect(drafts()).toEqual(["3 mg"]);
  await next();
  select(0, 5);
  gate({ ...insert(0, "0", 5), revision });
  expect([drafts(), server.taken.length]).toEqual([["30 mg"], taken]);
  vi.advanceTimersByTime(PAUSE_MS + 1);
  await next();
  go();
  expect([drafts(), server.taken.length]).toEqual([[], taken + 1]);
  expect(elements(server.pkg, "comment").map(lettersIn)).toEqual(["20 \u2192 30"]);
});
