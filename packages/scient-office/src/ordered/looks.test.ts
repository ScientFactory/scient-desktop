import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { isChange } from "./change.ts";
import { desk, inFile, looks, type TestPage, withPage } from "./testPage.ts";
import { elements, reopened, valueOf } from "./testRoom.ts";
import { HOLD_MS, PAUSE_MS } from "./turn.ts";

// A new look while someone else writes: One at a time, 3. `<b>so</b>` is bold, `{new}` suggested.

beforeEach(() => {
  vi.useFakeTimers();
  withPage();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LINES = ["Plain line", "Middle", "End"];
/** Ada's window has the turn, and says so to whoever asks, until she pauses. */
function writing(lines: ReadonlyArray<string> = LINES) {
  const all = desk(lines);
  const { server, ada, ben } = all;
  const free = all.writes();
  let isWriting = true;
  /** Some time goes by, and what was sent arrives. */
  const rest = async (ms = PAUSE_MS + 10) => {
    if (isWriting) server.room.turns.hear(ada.by, { busy: true });
    all.wait(ms);
    await vi.advanceTimersByTimeAsync(0);
    ben.go();
    await vi.advanceTimersByTimeAsync(0);
  };
  const stops = () => {
    isWriting = false;
    free();
  };
  const pauses = async () => {
    stops();
    await rest();
    await rest();
  };
  /** Ada changes something, and Ben sees it. */
  const does = (act: () => unknown) => {
    act();
    ada.push();
    ben.go();
  };
  return { server, ada, ben, rest, stops, pauses, does };
}
type All = ReturnType<typeof writing>;
const type = (ben: TestPage, text: string, at = 0, offset = 10) => {
  ben.click(at, offset);
  for (const key of text) ben.press(key);
};
const chord = (ben: TestPage, key: string) => ben.press(key, { ctrlKey: true });
/** Ben's letters behind the first line are on a card, and all of that line is selected. */
async function selected(isSuggesting = false, text = "abc") {
  const all = writing();
  all.ben.isSuggesting = isSuggesting;
  type(all.ben, text);
  await all.rest(HOLD_MS + 10);
  all.ben.select(0, 10, 0);
  await all.rest();
  return all;
}
const cards = ({ session }: TestPage) =>
  session.window!.drafts.map(({ text, waits }) => [text, waits === true]);
/** The words and looks in the file, what is on a card, and what Ben was told. */
const result = ({ server, ben }: All) => {
  const pkg = reopened(server.pkg);
  return {
    says: inFile(server).join("|"),
    looks: looks(pkg).join("|"),
    cards: cards(ben),
    told: [...ben.notices, ...ben.told.map(({ why }) => why)],
  };
};
const BOTH = [
  ["editing", false],
  ["suggesting", true],
] as const;
const ALL = BOTH.flatMap(([mode, is]) => ["b", "i", "u"].map((key) => [mode, key, is] as const));

describe("a new look waits behind what they wrote", () => {
  it.each(ALL)("%s, %s: makes no other card, and is done once", async (_, key, isSuggesting) => {
    const all = await selected(isSuggesting);
    const { ben, server } = all;
    const waiting = [["Plain lineabc", true]];
    chord(ben, key);
    await all.rest();
    expect(result(all)).toEqual({
      says: LINES.join("|"),
      looks: LINES.join("|"),
      cards: waiting,
      told: [],
    });
    await all.pauses();
    const line = `<${key}>Plain line</${key}>`;
    const done = {
      says: "Plain line{abc}|Middle|End",
      looks: `${line}abc|Middle|End`,
      cards: [],
      told: [],
    };
    expect(result(all)).toEqual(done);
    expect(ben.session.isWaiting).toBe(false);
    // The look is a suggestion too, if they suggest.
    const proposed = elements(server.pkg, "rPrChange").map((each) => valueOf(each, "author"));
    expect(proposed).toEqual(isSuggesting ? ["ben"] : []);
    await all.rest();
    const own = server.room.log.filter((each) => isChange(each) && each.by === ben.by);
    expect([result(all), own.length]).toEqual([done, 2]);
    // The look goes first, then the letters.
    ben.take();
    ben.session.undo();
    await all.rest();
    expect(result(all)).toEqual({ ...done, looks: "Plain lineabc|Middle|End" });
    ben.session.undo();
    await all.rest();
    expect(result(all).says).toBe(LINES.join("|"));
    ben.session.redo();
    ben.session.redo();
    await all.rest();
    expect(result(all)).toEqual(done);
  });
  it.each(BOTH)("%s: without one, the letters go in as before", async (_, isSuggesting) => {
    const all = await selected(isSuggesting);
    await all.pauses();
    expect(result(all)).toEqual({
      says: "Plain line{abc}|Middle|End",
      looks: "Plain lineabc|Middle|End",
      cards: [],
      told: [],
    });
  });
});

describe("where and how often", () => {
  const says = "Plain line{abc}|Middle|End";
  it.each<[string, string[], string]>([
    ["three looks", ["b", "i", "u"], "<u><i><b>Plain line</b></i></u>abc|Middle|End"],
    ["on and off", ["b", "b"], "Plain lineabc|Middle|End"],
    ["on, off and on", ["b", "b", "b"], "<b>Plain line</b>abc|Middle|End"],
  ])("%s, each once and in order", async (_, keys, looked) => {
    const all = await selected();
    for (const key of keys) chord(all.ben, key);
    await all.pauses();
    expect(result(all)).toEqual({ says, looks: looked, cards: [], told: [] });
    const other = await selected();
    for (const key of keys) {
      chord(other.ben, key);
      await other.rest();
    }
    await other.pauses();
    expect(result(other)).toEqual({ says, looks: looked, cards: [], told: [] });
  });
  it("the same with a button", async () => {
    const all = await selected();
    all.ben.button("b");
    await all.rest();
    all.ben.button("i");
    await all.pauses();
    const looked = "<i><b>Plain line</b></i>abc|Middle|End";
    expect(result(all)).toEqual({ says, looks: looked, cards: [], told: [] });
  });
  it("when they were as fast as the keys that wait", async () => {
    const all = writing();
    type(all.ben, "abc");
    all.ben.press("Home", { shiftKey: true });
    chord(all.ben, "b");
    await all.pauses();
    expect([result(all).cards, result(all).told]).toEqual([[], []]);
    expect(result(all).looks).toBe("<b>Plain lineabc</b>|Middle|End");
  });
  it("around the place where they wrote, and with letters before it", async () => {
    const at = async (offset: number, start: number, end: number) => {
      const all = writing();
      type(all.ben, "abc", 0, offset);
      await all.rest(HOLD_MS + 10);
      all.ben.select(0, start, end);
      chord(all.ben, "b");
      await all.pauses();
      expect([result(all).cards, result(all).told]).toEqual([[], []]);
      return result(all).looks.split("|")[0];
    };
    expect(await at(6, 0, 10)).toBe("<b>Plain abcline</b>");
    expect(await at(0, 6, 10)).toBe("abcPlain <b>line</b>");
    // What they had selected begins behind that.
    expect(await at(6, 6, 10)).toBe("Plain abc<b>line</b>");
    expect(await at(6, 0, 6)).toBe("<b>Plain </b>abcline");
  });
  it("over what they wrote something else for", async () => {
    const all = writing(["Dose 200 mg", "Middle", "End"]);
    all.ben.select(0, 5, 8);
    all.ben.press("7");
    await all.rest(HOLD_MS + 10);
    chord(all.ben, "b");
    await all.pauses();
    expect(result(all)).toEqual({
      says: "Dose [200]{7} mg|Middle|End",
      looks: "Dose <b>2007</b> mg|Middle|End",
      cards: [],
      told: [],
    });
    // They go on behind it.
    all.ben.press("5");
    await all.rest();
    expect(inFile(all.server)[0]).toBe("Dose 75 mg");
  });
  it("over several paragraphs, with letters in two of them", async () => {
    const all = writing();
    type(all.ben, "a");
    await all.rest(HOLD_MS + 10);
    type(all.ben, "z", 2, 3);
    await all.rest(HOLD_MS + 10);
    all.ben.selectOver({ at: 2, offset: 3 }, { at: 0, offset: 6 });
    chord(all.ben, "b");
    await all.pauses();
    expect(result(all)).toEqual({
      says: "Plain line{a}|Middle|End{z}",
      looks: "Plain <b>linea</b>|<b>Middle</b>|<b>End</b>z",
      cards: [],
      told: [],
    });
  });
  it("of the paragraph, where they still write", async () => {
    const all = writing();
    type(all.ben, "abc");
    await all.rest(HOLD_MS + 10);
    all.ben.button("center");
    await all.pauses();
    expect(result(all)).toEqual({ says, looks: "Plain lineabc|Middle|End", cards: [], told: [] });
    expect(elements(all.server.pkg, "jc").map((each) => valueOf(each, "val"))).toEqual(["center"]);
    // They go on behind what they wrote.
    all.ben.press("d");
    await all.rest();
    expect(result(all).says).toBe("Plain lineabcd|Middle|End");
  });
  it("leaves them where they write by then", async () => {
    const all = await selected();
    chord(all.ben, "b");
    type(all.ben, "xy", 2, 3);
    await all.rest(HOLD_MS + 10);
    await all.pauses();
    all.ben.press("z");
    await all.rest();
    all.ben.click(1, 0);
    await all.rest();
    await all.rest();
    const { looks: looked, cards: left, told } = result(all);
    expect([looked, left, told]).toEqual(["<b>Plain line</b>abc|Middle|Endxyz", [], []]);
  });
});

describe("only on what they saw, and otherwise they are told once", () => {
  const STALE = "the document changed";
  const bold = (all: All, at: number, end: number) => {
    const properties = [{ localName: "b" }];
    return { op: "setRunProperties", paragraphId: all.ada.place(at), start: 0, end, properties };
  };
  it.each<[string, (all: All) => unknown, string, unknown[]]>([
    [
      "she wrote there",
      ({ ada }) => ada.type(0, "The "),
      "The Plain line|Middle|End",
      [["Plain lineabc", false]],
    ],
    [
      "she made it look like that already",
      (all) => all.ada.op(bold(all, 0, 10) as never),
      "<b>Plain line</b>|Middle|End",
      [["Plain lineabc", false]],
    ],
    [
      "the paragraph is gone",
      ({ ada }) => ada.op({ op: "deleteBlock", blockId: ada.place(0) }),
      "Middle|End",
      [["Plain lineabc", false]],
    ],
  ])("%s", async (_, act, looked, left) => {
    const all = await selected();
    chord(all.ben, "b");
    all.does(() => act(all));
    await all.pauses();
    const { looks: is, cards: has, told } = result(all);
    expect([is, has, told]).toEqual([looked, left, [STALE]]);
  });
  it("she wrote between both ends of it, where they wrote nothing", async () => {
    const all = writing();
    all.ben.selectOver({ at: 0, offset: 0 }, { at: 2, offset: 3 });
    chord(all.ben, "b");
    await all.rest(HOLD_MS + 10);
    all.does(() => all.ada.type(1, "The "));
    await all.pauses();
    expect(result(all)).toMatchObject({ looks: "Plain line|The Middle|End", told: [STALE] });
  });
  it("she changed it before the keys that waited could go in", async () => {
    const all = writing();
    type(all.ben, "abc");
    all.ben.press("Home", { shiftKey: true });
    chord(all.ben, "b");
    all.does(() => all.ada.op(bold(all, 0, 10) as never));
    await all.pauses();
    // Letters take the look of what is before them.
    expect(result(all)).toMatchObject({
      looks: "<b>Plain lineabc</b>|Middle|End",
      told: [STALE],
    });
  });
  it("she wrote elsewhere, which is no matter", async () => {
    const all = await selected();
    chord(all.ben, "b");
    all.does(() => all.ada.type(1, "The "));
    await all.pauses();
    expect(result(all)).toEqual({
      says: "Plain line{abc}|The Middle|End",
      looks: "<b>Plain line</b>abc|The Middle|End",
      cards: [],
      told: [],
    });
  });
  it("they went from editing to suggesting meanwhile", async () => {
    const all = await selected();
    chord(all.ben, "b");
    all.ben.isSuggesting = true;
    await all.pauses();
    expect(result(all)).toMatchObject({
      says: "Plain line{abc}|Middle|End",
      looks: "Plain lineabc|Middle|End",
      cards: [],
    });
    expect(result(all).told).toHaveLength(1);
  });
  it("but they are not told of what waits, when nobody else writes", async () => {
    const { ben, wait, server } = desk(LINES);
    ben.select(0, 0, 5);
    chord(ben, "b");
    wait(PAUSE_MS);
    ben.go();
    expect([looks(server.pkg)[0], ben.notices, ben.told]).toEqual(["<b>Plain</b> line", [], []]);
  });
});

describe("the letters and the look are two things", () => {
  it("discarding the letters leaves the look, and they do not come back", async () => {
    const all = await selected();
    chord(all.ben, "b");
    all.ben.session.discard(all.ben.session.window!.drafts[0]!);
    await all.pauses();
    expect(result(all)).toEqual({
      says: LINES.join("|"),
      looks: "<b>Plain line</b>|Middle|End",
      cards: [],
      told: [],
    });
  });
  it("a window that closes keeps the letters, and says that something was not done", async () => {
    const all = await selected();
    const { session } = all.ben;
    expect([session.isWaiting, session.kept()?.isLost]).toEqual([false, undefined]);
    chord(all.ben, "b");
    // Also when it ends without a word.
    expect([session.isWaiting, session.kept()?.isLost]).toEqual([true, true]);
    const { drafts, waiting, isLost } = all.ben.close();
    expect([drafts.map(({ text }) => text), waiting, isLost]).toEqual([
      ["Plain lineabc"],
      [],
      true,
    ]);
    const other = await selected();
    expect(other.ben.close().isLost).toBeUndefined();
  });
  it("a button while they still write there, with the turn theirs by now", async () => {
    const all = writing();
    const { ben, server } = all;
    type(ben, "abc");
    await all.rest(10);
    ben.press("d");
    all.stops();
    await all.rest(10);
    ben.take();
    await all.rest(10);
    expect([result(all).cards, ben.session.turn.number]).toEqual([
      [["Plain lineabcd", true]],
      expect.any(Number),
    ]);
    ben.button("center");
    await all.rest(10);
    expect(result(all)).toMatchObject({ says: "Plain line{abcd}|Middle|End", cards: [], told: [] });
    expect(elements(server.pkg, "jc")).toHaveLength(1);
  });
});

const SEEDS = Number(process.env["SEEDS"] ?? 150);
const FIRST = Number(process.env["FIRST"] ?? 1);
/** Ben types and gives three looks at any moment, and Ada changes some of that. */
async function anyhow(seed: number) {
  let last = seed;
  const rnd = (n: number) => {
    last = (Math.imul(last ^ (last >>> 15), 2246822519) + 374761393) | 0;
    return ((last ^ (last >>> 13)) >>> 0) % n;
  };
  const all = writing(["One word", "Two words", "Three words"]);
  const { ben, ada } = all;
  ben.isSuggesting = rnd(2) === 0;
  const did: string[] = [];
  const waits = async () => {
    const ms = [0, 30, 500, 2100, 5000][rnd(5)]!;
    did.push(`${ms} ms`);
    await all.rest(ms);
  };
  let isWriting = true;
  for (const [i, key] of ["b", "i", "u"].entries()) {
    const at = rnd(3);
    const text = "xyz"[i]!.repeat(1 + rnd(2));
    const { length } = ben.texts[at]!;
    type(ben, text, at, rnd(2) === 0 ? length : rnd(length));
    did.push(`${text} in ${at}`);
    await waits();
    // By key, that waits behind the letters. The mouse is as fast as the page.
    if (ben.session.turn.isHeld) ben.press("Home", { shiftKey: true });
    else ben.select(at, 0, ben.texts[at]!.length);
    if (rnd(2) === 0) await waits();
    if (rnd(2) === 0) chord(ben, key);
    else ben.button(key as "b");
    did.push(key);
    if (rnd(3) === 0 && isWriting) {
      const there = rnd(3);
      all.does(() => ada.type(there, "A"));
      did.push(`Ada in ${there}`);
    }
    if (rnd(3) === 0 && isWriting) {
      isWriting = false;
      all.stops();
      did.push("turn");
    }
    await waits();
  }
  if (isWriting) all.stops();
  for (let i = 0; i < 4; i += 1) await all.rest();
  const { looks: looked, says, cards: left, told } = result(all);
  const done = ["b", "i", "u"].filter((key) => looked.includes(`<${key}>`));
  const counts = ["x", "y", "z"].map((letter) => {
    const count = did.find((each) => each.startsWith(letter))!.split(" ")[0]!.length;
    const isIn = says.split(letter).length - 1;
    const isLeft = left.some(([text]) => String(text).includes(letter.repeat(count)));
    return isIn === count || (isIn === 0 && isLeft);
  });
  const isRight =
    done.length + told.length === 3 && counts.every(Boolean) && left.every(([, waits]) => !waits);
  return { isRight, told: told.length, what: { seed, did, looked, says, left, told } };
}
it("does each look once or says that it did not, and keeps every letter, at any moment", async () => {
  const all: Array<Awaited<ReturnType<typeof anyhow>>> = [];
  for (let seed = FIRST; seed < FIRST + SEEDS; seed += 1) all.push(await anyhow(seed));
  expect(all.flatMap(({ isRight, what }) => (isRight ? [] : [what])).slice(0, 3)).toEqual([]);
  const { length } = all.filter(({ told }) => told > 0);
  expect([length > SEEDS / 20, length < SEEDS / 2]).toEqual([true, true]);
});
