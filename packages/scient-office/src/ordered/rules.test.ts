import { describe, expect, it } from "vite-plus/test";

import { runXml, smallFile } from "../testPeers.ts";
import { type Change, OPENING } from "./change.ts";
import { elements, lettersIn, pair, TestServer, TestWindow } from "./testRoom.ts";

const answers = ({ room }: TestServer) =>
  room.log.flatMap((entry) => ("refused" in entry ? [entry.why] : []));

describe("a change goes in", () => {
  it("only from the window that has the turn", () => {
    const { server, a, b, go, apart } = pair();
    a.type(0, "A");
    b.without(() => b.type(0, "B"));
    expect([b.texts[0], b.drafts, b.told.length]).toEqual(["10 mg", ["B10 mg"], 1]);
    go();
    expect([b.texts[0], apart()]).toEqual(["A10 mg", []]);

    const [change] = server.taken;
    const as = (more: Partial<Change>) =>
      server.room.submit({ ...change!, id: `${b.by}:77`, by: b.by, ...more }, b.by)?.why;
    expect(as({ turn: a.turn! })).toBe("it was not their turn");
    // Nor in the name of the one who has it.
    expect(server.room.submit({ ...change!, id: "x" }, b.by)?.why).toBe("it was not their turn");
  });

  it("only on the document it was made on", () => {
    const { server, a, b, go } = pair();
    a.type(0, "A");
    go();
    b.take();
    b.type(1, "B");
    const [change] = b.window.pending;
    expect(change!.seen).toBe(server.taken[0]!.id);
    expect(server.room.submit({ ...change!, id: `${b.by}:x`, seen: OPENING }, b.by)?.why).toBe(
      "the document changed",
    );
    go();
    expect(b.texts).toEqual(["A10 mg", "BB"]);
  });

  it("with all before it, also when someone else asks for the turn at once", () => {
    const { a, b, go, apart } = pair();
    for (const letter of "abc") a.type(0, letter);
    expect(a.window.pending).toHaveLength(3);
    b.type(0, "B");
    go();
    expect([b.texts[0], a.why, b.why, apart()]).toEqual(["Bcba10 mg", [], [], []]);
  });
});

it("gives the same answer however often a change is sent, also after starting again", () => {
  const { server, a, b } = pair();
  a.type(0, "A");
  const [change] = JSON.parse(JSON.stringify(a.window.pending)) as Change[];
  a.push();
  const no = { ...change!, id: `${b.by}:9`, by: b.by, seen: "nothing" };
  b.take();
  const said = server.room.submit({ ...no, turn: b.turn! }, b.by);
  expect(said?.why).toBe("the document changed");
  for (let i = 0; i < 2; i += 1) {
    // Sent again in a later turn it is still the same change.
    expect(server.room.submit({ ...change!, turn: 99 }, a.by)).toBeNull();
    expect(server.room.submit({ ...change!, effects: [] }, a.by)?.why).toContain("another");
    expect(server.room.submit({ ...no, turn: b.turn! }, b.by)).toEqual(said);
    server.restart();
  }
  expect([server.taken.length, answers(server)]).toEqual([1, ["the document changed"]]);
});

it("keeps what was typed when the line broke, and puts it in when nobody changed the document", () => {
  for (const isChanged of [false, true]) {
    const { a, b, go, apart } = pair(["one", "two"]);
    a.type(0, "kept ");
    // It never got there, and the turn went on.
    a.cut();
    b.take();
    if (isChanged) b.type(1, "other ");
    b.push();
    a.take();
    go();
    expect(b.texts).toEqual(isChanged ? ["one", "other two"] : ["kept one", "two"]);
    expect([a.drafts, a.told.length, apart()]).toEqual(
      isChanged ? [["kept one"], 1, []] : [[], 0, []],
    );
  }
});

describe("a window that closes before the server answered", () => {
  const closed = (server: TestServer, a: TestWindow) => {
    const left = JSON.parse(JSON.stringify(a.window.left())) as ReturnType<typeof a.window.left>;
    server.windows.splice(server.windows.indexOf(a), 1);
    a.cut();
    return left;
  };
  it("leaves its changes, which go in once", () => {
    const both = ["first one", "second two"];
    for (const isIn of [false, true]) {
      const { server, a, b } = pair(["one", "two"]);
      a.type(0, "first ");
      if (isIn) a.push();
      a.type(1, "second ");
      const next = new TestWindow(server, "ada", [closed(server, a)]);
      for (let i = 0; i < 3; i += 1) for (const each of [next, b]) each.sync();
      expect([b.texts, next.texts]).toEqual([both, both]);
      expect([next.window.pending, next.drafts]).toEqual([[], []]);
    }
  });
  it("gets drafts of them when someone else changed the document since", async () => {
    const { server, a, b } = pair(["one", "two"]);
    a.type(0, "first ");
    a.push();
    b.pull();
    a.type(1, "second ");
    a.erase(0, 0, 3);
    const left = closed(server, a);
    b.type(0, "B");
    b.push();
    const next = new TestWindow(server, "ada", [left]);
    // A number can be right only because something was deleted.
    expect([next.texts, next.drafts]).toEqual([
      ["Bfirst one", "two"],
      ["st one", "second two"],
    ]);
    await Promise.resolve();
    expect(next.told).toMatchObject([{ why: "the document changed" }]);
  });
  it("leaves what each window of one person had", () => {
    const server = new TestServer(smallFile(["A", "B"]));
    const [one, two, other] = ["ada", "ada", "ben"].map((who) => new TestWindow(server, who));
    one!.type(0, "first ");
    const first = closed(server, one!);
    two!.type(1, "second ");
    const second = closed(server, two!);
    other!.type(0, "X");
    other!.push();
    expect(new TestWindow(server, "ada", [first, second]).drafts).toEqual(["first A", "second B"]);
  });
});

it("names a new window of the same person anew", () => {
  const { server, a, go } = pair();
  a.type(0, "A");
  go();
  const next = new TestWindow(server, "ada");
  next.type(1, "N");
  next.push();
  expect([next.by === a.by, answers(server)]).toEqual([false, []]);
  expect(elements(server.pkg, "p").map(lettersIn)).toEqual(["A10 mg", "NB"]);
});

it("starts again from its list with the same document", () => {
  const { server, a, b, go, apart } = pair([`<w:p>${runXml("one")}</w:p>`, "two"]);
  a.type(0, "A");
  a.table(1);
  go();
  b.type(0, "B");
  go();
  const turns = server.taken.map(({ turn }) => turn);
  server.restart();
  expect(apart()).toEqual([]);
  a.type(0, "C");
  go();
  // A turn from before is never given twice.
  expect(server.taken.at(-1)!.turn).toBeGreaterThan(Math.max(...turns));
  expect(b.texts[0]).toBe("CBAone");
});
