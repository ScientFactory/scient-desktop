import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, it } from "vite-plus/test";

import { AgentDesk } from "./agentDesk.ts";
import { applyAgentEdits, type OfficeAgentEdit } from "./agentEdits.ts";
import { COMMAND_MS, OfficeDocument } from "./officeDocument.ts";
import { elements, lettersIn, valueOf } from "./ordered/testRoom.ts";
import { all, together } from "./testDocument.ts";
import { citationXml, partOf, runXml, wordFile } from "./testPeers.ts";
import { differences } from "./word/compare.ts";
import { openWord } from "./word/open.ts";

const by = { author: "Scient agent" };
type Edits = (id: (index: number) => string) => OfficeAgentEdit[];
/** Two people with these paragraphs, and an agent that has read them. */
function room(body: string[]) {
  const all = together(body);
  const { document, shared } = all;
  const ids = document.read().map(({ id }) => id);
  const id = (index: number) => ids[index]!;
  const desks = new Map<string, AgentDesk>();
  const desk = (actor = "agent:1") => {
    const known = desks.get(actor) ?? new AgentDesk(actor);
    if (!desks.has(actor)) known.read(document.read(), document.read());
    desks.set(actor, known);
    return known;
  };
  desk();
  /** All of it, or only these paragraphs. */
  const read = (actor?: string, ...only: ReadonlyArray<string>) =>
    desk(actor).read(
      document.read().filter((each) => only.length === 0 || only.includes(each.id)),
      document.read(),
    );
  const call = (edits: Edits, suggest = false, actor?: string) =>
    desk(actor).edit(edits(id), { ...by, suggest });
  const ask = async (...args: Parameters<typeof call>) => {
    const asked = call(...args);
    try {
      return (await asked.run(document, "d")).changed;
    } finally {
      asked.leave();
    }
  };
  /** Everyone pauses, so it gets its turn. */
  const agent = async (...args: Parameters<typeof ask>) => {
    const done = ask(...args);
    // So that a refusal is never without someone who hears it.
    done.catch(() => {});
    shared.go();
    return done;
  };
  const undo = async (actor = "agent:1") => {
    const done = document.undo(actor);
    shared.go();
    const now = await done;
    desk(actor).read(now ?? [], document.read());
    return now !== null;
  };
  return { ...all, id, desk, read, call, ask, agent, undo };
}
const replace =
  (old: string, next: string, index = 0): Edits =>
  (id) => [{ op: "replace", paragraph: id(index), old, new: next }];
const why = (done: Promise<unknown>) =>
  done.then(
    () => "it was done",
    (cause: Error) => cause.message,
  );

describe("an agent's command", () => {
  it.each(["accept", "reject"] as const)(
    "can %s a newly suggested replacement in the same window and undo that decision",
    async (decision) => {
      const { document, agent, read, undo } = room(["טיפול (MRI scan) בוצע.", "Unrelated"]);
      await agent(replace("בוצע", "הושלם"), true);
      read();
      const pending = document.read()[0]!.revisions;
      assert.lengthOf(pending, 1);
      assert.isTrue(pending[0]!.reviewable);
      await agent((id) => [{ op: "review", paragraph: id(0), revision: pending[0]!.id, decision }]);
      const reopened = new OfficeDocument(document.save().bytes);
      assert.equal(
        reopened.read()[0]!.text,
        decision === "accept" ? "טיפול (MRI scan) הושלם." : "טיפול (MRI scan) בוצע.",
      );
      assert.deepEqual(reopened.read()[0]!.revisions, []);
      assert.equal(reopened.read()[1]!.text, "Unrelated");
      assert.isTrue(await undo());
      assert.deepEqual(document.read()[0]!.revisions, pending);
    },
  );
  it("identifies an unsupported header without suggesting a reread or changing the body", async () => {
    const document = new OfficeDocument(wordFile(["Body"]));
    const desk = new AgentDesk("agent:1");
    const before = document.read();
    desk.read(before, before);
    const header = before.find((p) => p.story.endsWith("header1.xml"))!;
    const operation = desk.edit(
      [
        { op: "replace", paragraph: before[0]!.id, old: "Body", new: "Edited" },
        { op: "replace", paragraph: header.id, old: header.text, new: "New" },
      ],
      by,
    );
    assert.include(await why(operation.run(document, "d")), "header1.xml");
    assert.deepEqual(document.read(), before);
  });
  const refused: Array<readonly [string, Edits]> = [
    [
      "two replacements that overlap",
      (id) => [
        { op: "replace", paragraph: id(0), old: "100 mg", new: "200 mg" },
        { op: "replace", paragraph: id(0), old: "mg daily", new: "mcg daily" },
      ],
    ],
    [
      "the same words replaced twice",
      (id) => [
        { op: "replace", paragraph: id(0), old: "100", new: "200" },
        { op: "replace", paragraph: id(0), old: "100", new: "300" },
      ],
    ],
    [
      "a paragraph deleted and changed",
      (id) => [
        { op: "replace", paragraph: id(0), old: "100", new: "200" },
        { op: "delete", paragraph: id(0) },
      ],
    ],
    [
      "a paragraph deleted twice",
      (id) => [
        { op: "delete", paragraph: id(0) },
        { op: "delete", paragraph: id(0) },
      ],
    ],
    [
      "a good edit and one whose words are not there",
      (id) => [
        { op: "replace", paragraph: id(1), old: "Text", new: "Words" },
        { op: "replace", paragraph: id(0), old: "nothing", new: "x" },
      ],
    ],
    [
      "a good edit and a style nobody has",
      (id) => [
        { op: "replace", paragraph: id(1), old: "Text", new: "Words" },
        { op: "insert", after: id(1), text: ["hello"], style: "NoSuchStyle" },
      ],
    ],
    [
      "a character no file can hold",
      (id) => [
        { op: "replace", paragraph: id(1), old: "Text", new: "Words" },
        { op: "replace", paragraph: id(0), old: "100", new: "2\u000000" },
      ],
    ],
  ];
  it.each(refused)("changes nothing when it is refused: %s", async (_, edits) => {
    const { document, agent, everywhere } = room(["Dose 100 mg daily", "Text"]);
    assert.notEqual(await why(agent(edits)), "it was done");
    assert.isTrue(document.isSameSince(0));
    assert.deepEqual(everywhere(), all("Dose 100 mg daily|Text"));
  });

  it("is one change, each part where it was meant, and one step to take back", async () => {
    const { document, agent, undo, everywhere } = room(["Dose 100 mg daily", "Old", "End"]);
    const { length } = document.record.log;
    await agent((id) => [
      { op: "replace", paragraph: id(0), old: "daily", new: "weekly" },
      { op: "replace", paragraph: id(0), old: "100", new: "200" },
      { op: "format", paragraph: id(0), text: "Dose", bold: true },
      { op: "delete", paragraph: id(1) },
      { op: "insert", after: id(1), text: ["First", "Second"] },
      { op: "insert", after: id(1), text: ["Third"], style: "Normal" },
    ]);
    assert.deepEqual(everywhere(), all("Dose 200 mg weekly|First|Second|Third|End"));
    // The agent's window, and its change.
    assert.equal(document.record.log.length, length + 2);
    assert.isTrue(await undo());
    assert.deepEqual(everywhere(), all("Dose 100 mg daily|Old|End"));
  });

  it("works on after one that was refused, and in a file with other styles", async () => {
    const { agent, everywhere } = room(["Dose 1 mg", "End"]);
    for (let i = 1; i < 4; i += 1) {
      assert.match(await why(agent(replace("nothing", "x"))), /now reads/u);
      await agent(replace(`Dose ${i} mg`, `Dose ${i + 1} mg`));
    }
    assert.deepEqual(everywhere(), all("Dose 4 mg|End"));
  });

  it("says what it changed, as it is now", async () => {
    const { agent } = room(["Dose 1 mg", "End"]);
    const now = await agent((id) => [
      { op: "replace", paragraph: id(0), old: "1", new: "2" },
      { op: "insert", after: id(0), text: ["New"] },
    ]);
    assert.deepEqual(
      now.map(({ text }) => text),
      ["Dose 2 mg", "New"],
    );
  });

  it.each([
    ["complex", citationXml("(Cohen 2024)"), "\uFFFC(Cohen 2024)"],
    [
      "simple",
      `<w:fldSimple w:instr=" ADDIN X ">${runXml("(Cohen 2024)")}</w:fldSimple>`,
      "(Cohen 2024)",
    ],
  ])("edits right beside a citation and never inside it, %s field", async (_, cite, shown) => {
    const { document, agent } = room([
      `<w:p>${runXml("As shown ")}${cite}${runXml(" by Cohen and 1000 others.")}</w:p>`,
    ]);
    const now = () => document.read()[0]!.text;
    const text = `As shown ${shown} by Cohen and 1000 others.`;
    assert.equal(now(), text);
    assert.match(await why(agent(replace("(Cohen", "(Levi"))), /only be changed as a whole/u);
    assert.match(await why(agent(replace("2024) by", "2025) by"))), /only be changed as a whole/u);
    assert.equal(now(), text);
    await agent(replace("by Cohen and 1000", "by Levi and 1000"));
    await agent(replace("As shown", "As was shown"));
    assert.equal(now(), `As was shown ${shown} by Levi and 1000 others.`);
    assert.deepEqual(document.save().faults, []);
  });
});

describe("an agent's proposal on an earlier version", () => {
  it("is refused when someone changed that paragraph, and says what it reads now", async () => {
    const { ada, agent, read, everywhere } = room(["Give 10 mg", "End"]);
    ada.type(0, "0", 7);
    ada.sync();
    // The words it quotes are still there, but now they are half a number.
    for (let times = 0; times < 3; times += 1)
      assert.match(await why(agent(replace("10", "25"))), /Give 100 mg/u);
    assert.match(await why(agent(replace("100", "250"))), /changed since you read it/u);
    assert.deepEqual(everywhere(), all("Give 100 mg|End"));
    read();
    assert.match(await why(agent(replace("10", "25"))), /only a part of 100/u);
    await agent(replace("100", "250"));
    assert.deepEqual(everywhere(), all("Give 250 mg|End"));
  });
  it("is refused when the change came while it waited for its turn", async () => {
    const { shared, ada, ask, everywhere } = room(["Give 10 mg", "End"]);
    ada.type(0, "0", 7);
    // Nobody but Ada knows of that yet.
    const done = why(ask(replace("10", "25")));
    shared.go();
    assert.match(await done, /Give 100 mg/u);
    assert.deepEqual(everywhere(), all("Give 100 mg|End"));
  });
  it("goes in when only another paragraph changed", async () => {
    const { ada, agent, everywhere } = room(["Give 10 mg", "End"]);
    ada.type(1, "The ", 0);
    ada.sync();
    await agent(replace("10", "25"));
    assert.deepEqual(everywhere(), all("Give 25 mg|The End"));
  });
  it("does not delete what it never read", async () => {
    const { shared, document, agent, everywhere } = room(["A", "B"]);
    const { id } = document.read()[0]!;
    const del = [{ op: "delete", paragraph: id }] as const;
    const done = document.command("agent:2", (editor) =>
      applyAgentEdits(editor, del, by, new Map()),
    );
    shared.go();
    assert.match(await why(done), /was not read yet/u);
    await agent(() => [...del]);
    assert.deepEqual(everywhere(), all("B"));
  });
});

/** Each kind of edit, and what one of it makes of `Give 10 mg|End`. */
const KINDS: Array<readonly [string, Edits, string]> = [
  ["replace", replace("10", "100"), "Give 100 mg|End"],
  ["insert", (id) => [{ op: "insert", after: id(0), text: ["New"] }], "Give 10 mg|New|End"],
  ["delete", (id) => [{ op: "delete", paragraph: id(0) }], "End"],
];
describe("an agent that asks again because no answer came", () => {
  it.each(KINDS)("hears what came of the first time: %s", async (_, edits, text) => {
    const { shared, document, call, desk, everywhere } = room(["Give 10 mg", "End"]);
    const first = call(edits);
    const lost = first.run(document, "d");
    const meanwhile = call(edits);
    const waits = meanwhile.run(document, "d");
    shared.go();
    const done = await lost;
    const later = call(edits);
    assert.deepEqual([await waits, await later.run(document, "d")], [done, done]);
    assert.deepEqual(
      [first, meanwhile, later].map((each) => each.isRepeated),
      [false, true, true],
    );
    assert.deepEqual(everywhere(), all(text));
    // Taking it back is not done twice either, nor does it go on to the edit before.
    for (const isRepeated of [false, true]) {
      const undo = desk().undo(done.edit!);
      const undone = undo.run(document, "d");
      shared.go();
      await undone;
      assert.equal(undo.isRepeated, isRepeated);
      assert.deepEqual(everywhere(), all("Give 10 mg|End"));
    }
  });
  it.each(KINDS)("does nothing on a paragraph that changed: %s", async (kind, edits) => {
    const { ada, agent, everywhere } = room(["Give 10 mg", "End"]);
    ada.type(0, "0", 7);
    ada.sync();
    for (let times = 0; times < 2; times += 1)
      assert.match(await why(agent(edits)), /now reads: Give 100 mg/u, kind);
    assert.deepEqual(everywhere(), all("Give 100 mg|End"));
  });
  it("does it once more when it has read what came of the first time", async () => {
    const { agent, read, everywhere } = room(["One", "End"]);
    const insert: Edits = (id) => [{ op: "insert", after: id(0), text: ["New"] }];
    await agent(insert);
    read();
    await agent(insert);
    assert.deepEqual(everywhere(), all("One|New|New|End"));
  });
  const insert: Edits = (id) => [{ op: "insert", after: id(0), text: ["New"] }];
  it("is asking again also when it read while the first waited for the document", async () => {
    const { shared, document, call, read, everywhere } = room(["One", "End"]);
    const first = call(insert);
    read();
    const done = first.run(document, "d");
    shared.go();
    await done;
    // The answer is still on its way.
    read();
    const again = call(insert);
    assert.deepEqual([again.isRepeated, await again.run(document, "d")], [true, await done]);
    assert.deepEqual(everywhere(), all("One|New|End"));
    for (const each of [first, again]) each.leave();
    read();
    assert.isFalse(call(insert).isRepeated);
  });
  it.each(["a person", "another agent"])(
    "puts it in once more when it has read that %s took it out",
    async (who) => {
      const { ada, document, id, call, agent, read, everywhere } = room(["One", "End"]);
      const [made] = await agent(insert);
      if (who === "a person") {
        ada.op({ op: "deleteBlock", blockId: ada.place(1) });
        ada.sync();
      } else await agent(() => [{ op: "delete", paragraph: made!.id }], false, "agent:2");
      assert.deepEqual(everywhere(), all("One|End"));
      // Of these it may not know yet that the new one is gone.
      read("agent:1", id(0));
      const again = call(insert);
      const { changed } = await again.run(document, "d");
      again.leave();
      assert.deepEqual([again.isRepeated, changed[0]!.id], [true, made!.id]);
      // With this it has read the rest, too.
      read("agent:1", id(1));
      await agent(insert);
      assert.deepEqual(everywhere(), all("One|New|End"));
    },
  );
  it("hears of its undo what came of it, whatever it read since and only if it was its own", async () => {
    const { shared, document, ada, call, desk, read, everywhere } = room(["Give 10 mg", "End"]);
    const doing = call(replace("10", "100")).run(document, "d");
    shared.go();
    const { edit } = await doing;
    const undoing = desk().undo(edit!).run(document, "d");
    shared.go();
    const undone = await undoing;
    read();
    ada.type(0, "5", 6);
    everywhere();
    const again = desk().undo(edit!);
    assert.deepEqual([again.isRepeated, await again.run(document, "d")], [true, undone]);
    // Another desk, as after a restart, finds the same in the log.
    const late = await new AgentDesk("agent:1").undo(edit!).run(document, "d");
    assert.deepEqual(late, { ...undone, isRepeated: true });
    const other = why(desk("agent:2").undo(edit!).run(document, "d"));
    shared.go();
    assert.match(await other, /cannot be taken back/u);
    assert.deepEqual(everywhere(), all("Give 150 mg|End"));
  });
  it.each([false, true])(
    "takes back a named edit after unrelated typing, including after restart (suggest=%s)",
    async (suggest) => {
      const { shared, document, ada, call, desk, everywhere } = room(["Give 10 mg", "סוף"]);
      const doing = call(replace("10", "100"), suggest).run(document, "d");
      shared.go();
      const { edit } = await doing;
      ada.type(1, "הערה ", 0);
      ada.sync();
      const restart = (source: OfficeDocument) =>
        new OfficeDocument(source.opening, structuredClone(source.record.log));
      const reopened = restart(document);
      const undoing = desk().undo(edit!).run(document, "d");
      shared.go();
      const undone = await undoing;
      assert.deepEqual(everywhere(), all("Give 10 mg|הערה סוף"));
      assert.deepEqual(
        undone.changed.map((p) => p.text),
        ["Give 10 mg"],
      );
      assert.deepEqual(document.read()[0]!.revisions, []);
      const afterRestart = await new AgentDesk("agent:1").undo(edit!).run(reopened, "d");
      assert.deepEqual(afterRestart, { ...undone, entries: reopened.entries });
      assert.deepEqual(differences(document.pkg, reopened.pkg), []);
      const again = restart(reopened);
      const count = again.entries;
      const retry = await new AgentDesk("agent:1").undo(edit!).run(again, "d");
      assert.deepEqual(retry, { ...afterRestart, isRepeated: true });
      assert.equal(again.entries, count);
      assert.deepEqual(again.save().faults, []);
    },
  );

  it("takes back 20 corrections in one step while preserving another agent's table edit and human typing", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `Dose ${i} mg`);
    const { shared, document, call, desk, ada, agent, everywhere } = room([
      ...lines,
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Old</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
      "End",
    ]);
    const doing = call((id) =>
      lines.map((_, i) => ({
        op: "replace",
        paragraph: id(i),
        old: "Dose",
        new: "Amount",
      })),
    ).run(document, "d");
    shared.go();
    const { edit, changed } = await doing;
    assert.lengthOf(changed, 20);
    await agent(replace("Old", "New", 20), false, "agent:2");
    ada.type(21, "The ", 0);
    ada.sync();
    const undoing = desk().undo(edit!).run(document, "d");
    shared.go();
    assert.lengthOf((await undoing).changed, 20);
    assert.deepEqual(everywhere(), all([...lines, "New", "The End"].join("|")));
  });

  it("takes back two named edits out of order without resurrecting the first", async () => {
    const { shared, document, call, desk, everywhere } = room(["One", "Two"]);
    const first = call(replace("One", "1")).run(document, "d");
    shared.go();
    const { edit: a } = await first;
    const second = call(replace("Two", "2", 1), false, "agent:2").run(document, "d");
    shared.go();
    const { edit: b } = await second;
    const other = why(desk("agent:2").undo(a!).run(document, "d"));
    shared.go();
    assert.match(await other, /cannot be taken back/u);
    const undoA = desk().undo(a!).run(document, "d");
    shared.go();
    await undoA;
    assert.deepEqual(everywhere(), all("One|2"));
    const undoB = desk("agent:2").undo(b!).run(document, "d");
    shared.go();
    await undoB;
    assert.deepEqual(everywhere(), all("One|Two"));
  });

  it.each(["typing", "formatting", "structure"] as const)(
    "refuses the whole named undo on conflict or unsupported %s",
    async (kind) => {
      const { shared, document, ada, call, desk, everywhere, agent } = room(["One", "Two", "End"]);
      const doing = call((id) => [
        { op: "replace", paragraph: id(0), old: "One", new: "1" },
        kind === "structure"
          ? { op: "insert", after: id(1), text: ["New"] }
          : { op: "replace", paragraph: id(1), old: "Two", new: "2" },
      ]).run(document, "d");
      shared.go();
      const { edit } = await doing;
      if (kind === "formatting")
        await agent((id) => [{ op: "format", paragraph: id(1), text: "2", bold: true }]);
      else {
        ada.type(kind === "typing" ? 1 : 3, "x", 0);
        ada.sync();
      }
      const before = everywhere();
      const count = document.entries;
      const refusal = why(desk().undo(edit!).run(document, "d"));
      shared.go();
      assert.match(await refusal, /cannot be taken back/u);
      assert.equal(document.entries, count);
      assert.deepEqual(everywhere(), before);
    },
  );

  it("takes back nothing twice after a restart", async () => {
    const { shared, document, call } = room(["Give 10 mg", "End"]);
    const doing = call(replace("10", "100")).run(document, "d");
    shared.go();
    const { edit } = await doing;
    const again = new OfficeDocument(document.opening, document.record.log);
    for (let times = 0; times < 2; times += 1) {
      await new AgentDesk("agent:1").undo(edit!).run(again, "d");
      assert.equal(again.read()[0]!.text, "Give 10 mg");
    }
    // It never read that document since.
    const blind = new AgentDesk("agent:1").edit(
      replace("10", "100")(() => again.read()[0]!.id),
      by,
    );
    assert.match(await why(blind.run(again, "d")), /was not read yet/u);
  });
  it("is done for whoever still waits when another request for it stops", async () => {
    const { shared, document, call, everywhere } = room(["One", "End"]);
    const edits = replace("One", "1");
    const stops = call(edits);
    void stops.run(document, "d");
    const waits = call(edits).run(document, "d");
    stops.leave();
    shared.go();
    await waits;
    assert.deepEqual(everywhere(), all("1|End"));
  });
  it("is refused when two of its own edits were asked for on one version", async () => {
    const { shared, document, call, everywhere } = room(["Give 10 mg", "End"]);
    const first = call(replace("10", "100")).run(document, "d");
    const second = why(call(replace("10 mg", "20 mg")).run(document, "d"));
    shared.go();
    await first;
    assert.match(await second, /now reads: Give 100 mg/u);
    assert.deepEqual(everywhere(), all("Give 100 mg|End"));
  });
});

describe("an agent's turn", () => {
  it("comes in a pause, with one whole command, and people's letters stay in order", async () => {
    const { shared, document, ada, ask, everywhere } = room(["One", "Two"]);
    ada.type(0, "a", 3);
    const done = ask(replace("Two", "Three", 1));
    ada.type(0, "b", 4);
    assert.notInclude(document.read()[1]!.text, "Three");
    shared.go();
    await done;
    ada.type(0, "c", 5);
    assert.deepEqual(everywhere(), all("Oneabc|Three"));
  });
  it("ends with an error when nobody pauses", async () => {
    const { shared, document, ada, ask } = room(["One", "Two"]);
    ada.type(0, "a", 3);
    ada.push();
    // Her window says that she is writing, whenever it is asked.
    ada.hear = () => shared.document.hear(ada.by, { turn: { busy: true } });
    const done = why(ask(replace("Two", "Three", 1)));
    for (let passed = 0; passed < COMMAND_MS; passed += 1000) {
      shared.clock += 1000;
      document.tick();
      shared.deliver();
    }
    assert.match(await done, /Nothing was changed/u);
    assert.equal(document.read()[1]!.text, "Two");
  });
  it("comes when the one who had it is gone", async () => {
    const { shared, document, ada, ask } = room(["One", "Two"]);
    ada.type(0, "a", 3);
    ada.push();
    ada.cut();
    const done = ask(replace("Two", "Three", 1));
    shared.clock += 5000;
    document.tick();
    await done;
    assert.equal(document.read()[1]!.text, "Three");
  });
});

describe("what an agent did", () => {
  it("can be taken back by it, one step after another, until something else changes", async () => {
    const { ada, agent, undo, everywhere } = room(["One", "Two"]);
    await agent(replace("One", "1"));
    await agent(replace("Two", "2", 1));
    assert.isTrue(await undo());
    assert.deepEqual(everywhere(), all("1|Two"));
    assert.isTrue(await undo());
    assert.deepEqual(everywhere(), all("One|Two"));
    assert.isFalse(await undo());
    await agent(replace("Two", "2", 1));
    ada.type(0, "x", 0);
    ada.sync();
    assert.isFalse(await undo());
    assert.deepEqual(everywhere(), all("xOne|2"));
  });
  it("is not taken back by another agent", async () => {
    const { agent, undo, everywhere } = room(["One", "Two"]);
    await agent(replace("One", "1"));
    assert.isFalse(await undo("agent:2"));
    assert.deepEqual(everywhere(), all("1|Two"));
  });
  it("can be taken back by a person, and made again", async () => {
    const { ada, agent, undo, everywhere } = room(["One", "Two"]);
    ada.type(1, "x", 0);
    ada.sync();
    await agent((id) => [
      { op: "replace", paragraph: id(0), old: "One", new: "1" },
      { op: "insert", after: id(0), text: ["New"] },
    ]);
    assert.isTrue(ada.step("undo"));
    assert.deepEqual(everywhere(), all("One|xTwo"));
    assert.isFalse(await undo());
    assert.isTrue(ada.step("redo"));
    assert.deepEqual(everywhere(), all("1|New|xTwo"));
    assert.isTrue(ada.step("undo"));
    assert.isTrue(ada.step("undo"));
    assert.deepEqual(everywhere(), all("One|Two"));
  });
  it("can be taken back after a restart", async () => {
    const { document, agent } = room(["One", "Two"]);
    await agent(replace("One", "1"));
    await agent(replace("Two", "2", 1));
    const copy = JSON.parse(JSON.stringify(document.record.log)) as typeof document.record.log;
    const again = new OfficeDocument(document.opening, copy);
    const now = () => again.read().map(({ text }) => text);
    assert.isNotNull(await again.undo("agent:1"));
    assert.deepEqual(now(), ["1", "Two"]);
    assert.isNotNull(await again.undo("agent:1"));
    assert.deepEqual(now(), ["One", "Two"]);
    assert.isNull(await again.undo("agent:1"));
    assert.deepEqual(again.save().faults, []);
  });
});

describe("an agent and suggestions", () => {
  const marked = (document: OfficeDocument) =>
    ["del", "ins"].map((name) =>
      elements(document.pkg, name)
        .map((each) => `${valueOf(each, "author")}: ${lettersIn(each)}`)
        .join(),
    );
  it("suggests in its own name", async () => {
    const { document, agent, everywhere } = room(["Give 10 mg", "End"]);
    await agent(replace("10", "25"), true);
    assert.deepEqual(marked(document), ["Scient agent: 10", "Scient agent: 25"]);
    assert.deepEqual(everywhere(), {
      ...all("Give 1025 mg|End"),
      server: "Give 25 mg|End",
      file: "Give 25 mg|End",
      restarted: "Give 25 mg|End",
    });
  });
  it("revises its own suggestion only with tracking on, even after a journal replay", async () => {
    const { document, agent, everywhere } = room(["Give 10 mg", "End"]);
    await agent(replace("10", "20"), true);
    assert.match(await why(agent(replace("20", "30"))), /suggestion/u);
    assert.match(await why(agent(replace("20", "30"), true, "agent:2")), /suggestion/u);
    await agent(replace("20", "30"), true);
    assert.deepEqual(marked(document), ["Scient agent: 10", "Scient agent: 30"]);
    assert.equal(everywhere().file, "Give 30 mg|End");
    const replay = new OfficeDocument(document.opening, document.record.log);
    const desk = new AgentDesk("agent:1");
    desk.read(replay.read(), replay.read());
    const revise = desk.edit(
      replace("30", "40")(() => replay.read()[0]!.id),
      { ...by, suggest: true },
    );
    await revise.run(replay, "d");
    assert.deepEqual(marked(replay), ["Scient agent: 10", "Scient agent: 40"]);
  });
  it("extends its own proposed words with tracking on", async () => {
    const { document, agent } = room(["Give 10 mg"]);
    await agent(replace("mg", "mg daily"), true);
    await agent(replace("daily", "daily now"), true);
    assert.deepEqual(marked(document), ["", "Scient agent:  daily now"]);
  });
  it("can revise its proposed paragraph but leaves the paragraph break for the editor to review", async () => {
    const { document, agent, everywhere } = room(["First", "Middle", "Last"]);
    const [made] = await agent((id) => [{ op: "insert", after: id(0), text: ["daily"] }], true);
    assert.isFalse(made!.revisions[0]!.reviewable);
    await agent(() => [{ op: "replace", paragraph: made!.id, old: "daily", new: "weekly" }], true);
    assert.equal(everywhere().file, "First|weekly|Middle|Last");
    assert.deepEqual(
      document.read()[1]!.revisions.map((r) => [r.proposed, r.reviewable]),
      [["weekly", false]],
    );
    const [deleted] = await agent((id) => [{ op: "delete", paragraph: id(1) }], true);
    assert.isFalse(deleted!.revisions[0]!.reviewable);
  });
  it.each(["comment", "format"] as const)(
    "retains Ada's bold suggestion when a %s splits a run",
    async (op) => {
      const { document, agent } = room([
        '<w:p><w:r><w:rPr><w:b/><w:rPrChange w:id="21" w:author="Ada"><w:rPr/></w:rPrChange></w:rPr><w:t>Bold text here</w:t></w:r></w:p>',
      ]);
      assert.deepInclude(document.read()[0]!.revisions[0]!, {
        kind: "format",
        detail: "bold=true",
        author: "Ada",
        start: 0,
        reviewable: false,
      });
      await agent((id) => [
        op === "comment"
          ? { op, paragraph: id(0), text: "text", comment: "Check" }
          : { op, paragraph: id(0), text: "text", italic: true },
      ]);
      const saved = document.save();
      assert.deepEqual(saved.faults, []);
      const reopened = new OfficeDocument(saved.bytes);
      assert.deepEqual(
        elements(reopened.pkg, "rPrChange").map((mark) => valueOf(mark, "author")),
        ["Ada", "Ada", "Ada"],
      );
      if (op === "comment") assert.include(partOf(saved.bytes, "word/comments.xml"), "Check");
      else assert.include(partOf(saved.bytes), "<w:i/>");
    },
  );
  it.each(["ins", "del"])(
    "shows a standalone %s paragraph mark without offering to decide it",
    async (mark) => {
      const { document, agent } = room([
        `<w:p><w:pPr><w:rPr><w:${mark} w:author="Ada" w:id="2"/></w:rPr></w:pPr>${runXml("Now")}</w:p>`,
        "End",
      ]);
      const [item] = document.read()[0]!.revisions;
      assert.deepInclude(item!, {
        kind: "paragraphMark",
        start: 3,
        author: "Ada",
        reviewable: false,
        detail: mark === "ins" ? "insert" : "delete",
      });
      assert.match(
        await why(
          agent((id) => [
            { op: "review", paragraph: id(0), revision: item!.id, decision: "accept" },
          ]),
        ),
        /Review it in the document/u,
      );
    },
  );
  it("shows a pending move and leaves it open for the editor", () => {
    const { document } = room([
      `<w:p><w:moveToRangeStart w:id="2" w:author="Ada" w:name="m"/><w:moveTo w:id="3" w:author="Ada">${runXml("Now")}</w:moveTo><w:moveToRangeEnd w:id="2"/></w:p>`,
    ]);
    assert.deepInclude(document.read()[0]!.revisions[0]!, {
      kind: "moveTo",
      start: 0,
      proposed: "Now",
      author: "Ada",
      reviewable: false,
    });
  });
  it("inserts a paragraph after tracked paragraph formatting without resolving it", async () => {
    const { document, agent } = room([
      `<w:p><w:pPr><w:jc w:val="center"/><w:pPrChange w:id="21" w:author="Ada"><w:pPr/></w:pPrChange></w:pPr>${runXml("Bold text here")}</w:p>`,
    ]);
    assert.deepInclude(document.read()[0]!.revisions[0]!, {
      kind: "format",
      detail: "alignment=center",
      author: "Ada",
      start: 14,
      reviewable: false,
    });
    await agent((id) => [{ op: "insert", after: id(0), text: ["next"] }]);
    const reopened = new OfficeDocument(document.save().bytes);
    assert.equal(reopened.read()[1]!.text, "next");
    assert.equal(valueOf(elements(reopened.pkg, "pPrChange")[0]!, "author"), "Ada");
  });
  it("comments on someone else's suggestion, and does not suggest over it", async () => {
    const { document, ada, agent, read } = room(["Give 10 mg", "End"]);
    ada.propose(0, 5, 7, "20");
    ada.sync();
    read();
    assert.match(await why(agent(replace("20", "30"), true)), /comment on it/u);
    assert.deepEqual(marked(document), ["Ada: 10", "Ada: 20"]);
    await agent((id) => [{ op: "comment", paragraph: id(0), text: "20", comment: "30?" }]);
    assert.deepEqual(marked(document), ["Ada: 10", "Ada: 20"]);
    assert.include(partOf(document.save().bytes, "word/comments.xml"), "30?");
    assert.deepEqual(document.save().faults, []);
  });
  it.each(["accept", "reject"] as const)(
    "can explicitly %s the exact suggestion, undo and reopen",
    async (decision) => {
      const { document, ada, agent, read, everywhere, undo } = room(["Give 10 mg", "End"]);
      ada.propose(0, 5, 7, "20");
      ada.sync();
      read();
      const pending = document.read()[0]!.revisions;
      assert.lengthOf(pending, 1);
      const { id: revision, wordIds, ...context } = pending[0]!;
      assert.deepEqual(context, {
        author: "Ada",
        original: "10",
        proposed: "20",
        start: 5,
        reviewable: true,
        kind: "replace",
      });
      assert.deepEqual(
        wordIds,
        ["del", "ins"].map((name) => valueOf(elements(document.pkg, name)[0]!, "id")!),
      );
      const review: Edits = (id) => [{ op: "review", paragraph: id(0), revision, decision }];
      assert.match(await why(agent(review, true)), /separate command/u);
      assert.match(
        await why(agent((id) => [...review(id), ...replace("End", "Last", 1)(id)])),
        /separate command/u,
      );
      assert.match(
        await why(agent((id) => [{ op: "review", paragraph: id(0), revision: "wrong", decision }])),
        /suggestion/u,
      );
      const changed = await agent(review);
      assert.deepEqual(changed[0]!.revisions, []);
      const value = decision === "accept" ? "20" : "10";
      assert.deepEqual(everywhere(), all(`Give ${value} mg|End`));
      assert.deepEqual(marked(new OfficeDocument(document.save().bytes)), ["", ""]);
      await agent(replace(value, "30"));
      assert.deepEqual(everywhere(), all("Give 30 mg|End"));
      assert.isTrue(await undo());
      assert.isTrue(await undo());
      assert.deepEqual(everywhere().faults, "");
      const reopened = new OfficeDocument(document.save().bytes);
      assert.deepEqual(marked(reopened), ["Ada: 10", "Ada: 20"]);
      assert.deepEqual(reopened.read()[0]!.revisions, pending);
    },
  );
  it("rejects a deletion while keeping another suggestion in that paragraph", async () => {
    const { document, agent } = room([
      `<w:p><w:del w:id="2" w:author="Ben"><w:r><w:delText>Give</w:delText></w:r></w:del>${runXml(" now ")}<w:ins w:id="3" w:author="Ada">${runXml("20")}</w:ins></w:p>`,
    ]);
    const [deletion] = document.read()[0]!.revisions;
    assert.equal(deletion!.original, "Give");
    assert.equal(deletion!.proposed, "");
    await agent((id) => [
      { op: "review", paragraph: id(0), revision: deletion!.id, decision: "reject" },
    ]);
    const reopened = new OfficeDocument(document.save().bytes);
    assert.deepEqual(marked(reopened), ["", "Ada: 20"]);
    assert.equal(reopened.read()[0]!.text, "Give now 20");
  });
  it("refuses a review if two suggestions reuse the same Word id", async () => {
    const inserted = (text: string) => `<w:ins w:id="3" w:author="Ada">${runXml(text)}</w:ins>`;
    const { document, agent } = room([
      `<w:p>${inserted("Give")}${runXml(" now ")}${inserted("20")}</w:p>`,
    ]);
    const [first] = document.read()[0]!.revisions;
    assert.match(
      await why(
        agent((id) => [
          { op: "review", paragraph: id(0), revision: first!.id, decision: "accept" },
        ]),
      ),
      /cannot be decided separately/u,
    );
    assert.deepEqual(marked(document), ["", "Ada: Give,Ada: 20"]);
  });
  it("preserves a suggestion while editing an unrelated word in the same paragraph", async () => {
    const { document, ada, agent, read, everywhere } = room(["Give 10 mg", "End"]);
    ada.propose(0, 5, 7, "20");
    ada.sync();
    read();
    await agent(replace("Give 20 mg", "Offer 20 mg"));
    assert.equal(everywhere().file, "Offer 20 mg|End");
    assert.deepEqual(marked(new OfficeDocument(document.save().bytes)), ["Ada: 10", "Ada: 20"]);
  });
  it("refuses a stale review even when only the author's name changed", async () => {
    const open = (author: string) =>
      new OfficeDocument(
        wordFile([
          `<w:p w14:paraId="11111111"><w:ins w:id="10" w:author="${author}">${runXml("20")}</w:ins></w:p>`,
        ]),
      );
    const first = open("Ada");
    const now = open("Ben");
    const desk = new AgentDesk("agent:1");
    desk.read(first.read(), first.read());
    const { id, revisions } = first.read()[0]!;
    const review = () =>
      desk
        .edit([{ op: "review", paragraph: id, revision: revisions[0]!.id, decision: "accept" }], by)
        .run(now, "d");
    assert.match(await why(review()), /changed since you read/u);
    desk.read(now.read(), now.read());
    assert.match(await why(review()), /suggestion is not available/u);
    assert.deepEqual(marked(now), ["", "Ben: 20"]);
  });
  it("requires another read when someone accepted the displayed text", async () => {
    const { document, ada, agent, read } = room(["Give 10 mg", "End"]);
    ada.propose(0, 5, 7, "20");
    ada.sync();
    read();
    ada.op({ op: "acceptAllRevisions" });
    ada.sync();
    assert.equal(document.read()[0]!.text, "Give 20 mg");
    assert.match(await why(agent(replace("20", "30"))), /changed since you read/u);
    read();
    await agent(replace("20", "30"));
    assert.equal(document.read()[0]!.text, "Give 30 mg");
  });
  it("refuses a direct edit that would decide a suggestion, including the rest of the batch", async () => {
    const { document, ada, agent, read, everywhere } = room(["Give 10 mg", "End"]);
    ada.propose(0, 5, 7, "20");
    ada.sync();
    read();
    for (const edits of [
      replace("20", "30"),
      replace("20", "200"),
      (id) => [{ op: "format", paragraph: id(0), text: "20", bold: true }],
      (id) => [{ op: "delete", paragraph: id(0) }],
      (id) => [...replace("End", "Changed", 1)(id), ...replace("20", "30")(id)],
    ] satisfies Edits[]) {
      assert.match(await why(agent(edits)), /suggestion/u);
      assert.deepEqual(marked(document), ["Ada: 10", "Ada: 20"]);
      assert.equal(everywhere().file, "Give 20 mg|End");
    }
  });
});

it("puts a comment on the quoted words after a tracked deletion", async () => {
  const { document, agent } = room(["One two three four five", "End"]);
  await agent(replace("One ", ""), true);
  await agent((id) => [
    { op: "comment", paragraph: id(0), text: "three four", comment: "Source?" },
  ]);
  const xml = partOf(document.save().bytes);
  const inside = xml.slice(xml.indexOf("<w:commentRangeStart"), xml.indexOf("<w:commentRangeEnd"));
  const quoted = [...inside.matchAll(/<w:t[^>]*>([^<]*)</gu)].map((match) => match[1]).join("");
  assert.equal(quoted, "three four");
  assert.include(xml, "<w:del ");
});

it.each([false, true])("keeps a pasted citation if it was copied in Scient (%s)", (own) => {
  const { document, ada, ben, everywhere } = together(["End"]);
  // What the web app tells the engine's patch about a paste, see ownCopies.ts there.
  const copies = Symbol.for("scient.office.copies");
  const page = globalThis as Record<symbol, unknown>;
  page[copies] = { pasting: own, paste: (_: Uint8Array, run: () => unknown) => run() };
  try {
    const fragmentBytes = wordFile([`<w:p>${citationXml("(Cohen 2024)")}</w:p>`]);
    const at = { paragraphId: ada.place(0), offset: 0, lastMarkCovered: false, priorOps: [] };
    const more = { fragmentBytes, actorId: ada.by };
    assert.isTrue(
      ada.act(() => ada.store.applyFragmentPaste({ kind: "body" }, { ...at, ...more }).ok),
    );
  } finally {
    delete page[copies];
  }
  assert.equal(everywhere().faults, "");
  assert.deepEqual(ben.texts, ada.texts);
  const saved = partOf(document.save().bytes);
  assert.include(saved, "(Cohen 2024)");
  assert.equal(saved.includes("ZOTERO_ITEM"), own);
});

describe("a window that sends what is no change", () => {
  const one = { id: "", by: "", turn: 0, seen: "", effects: [] as unknown[] };
  it.each([
    ["nothing it could be", { effects: [{ kind: "nothing" }] }],
    ["a place that is not there", { effects: [{ kind: "splice", parent: "x", put: ["y"] }] }],
    ["no list", { effects: 7 }],
    ["no names", { effects: [{ kind: "putNode", descriptor: null }] }],
  ])("is refused, and everyone else goes on: %s", (_, more) => {
    const { shared, document, ada, ben, everywhere } = together(["Dose 1 mg", "Text"]);
    ada.type(0, "0", 6);
    ada.sync();
    ben.take();
    const seen = document.record.log.findLast(({ entry }) => "effects" in entry)!.entry;
    const bad = { ...one, id: `${ben.by}:99`, by: ben.by, turn: ben.turn, ...more };
    document.hear(ben.by, { change: { ...bad, seen: (seen as { id: string }).id } as never });
    assert.property(document.record.log.at(-1)!.entry, "refused");
    shared.go();
    ben.type(1, "!", 4);
    assert.deepEqual(everywhere(), all("Dose 10 mg|Text!"));
  });
});

it("F7: notices a picture that is another one in the file", () => {
  const files = unzipSync(wordFile(["Text"]));
  files["word/media/image9.png"] = new Uint8Array([1, 2, 3]);
  files["[Content_Types].xml"] = strToU8(
    strFromU8(files["[Content_Types].xml"]!).replace(
      "</Types>",
      '<Override PartName="/word/media/image9.png" ContentType="image/png"/></Types>',
    ),
  );
  const one = openWord(zipSync(files));
  files["word/media/image9.png"] = new Uint8Array([1, 2, 4]);
  assert.deepEqual(differences(one, one), []);
  assert.deepEqual(differences(one, openWord(zipSync(files))), [
    "/word/media/image9.png: another file",
  ]);
});
