import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { inFile, TestPage, withPage, writing } from "./testPage.ts";
import { HOLD_MS, PAUSE_MS } from "./turn.ts";

// Words from an input method that someone began without the turn.

beforeEach(() => {
  vi.useFakeTimers();
  withPage();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A word in the steps the browser says it. */
function begins(ben: TestPage) {
  ben.compose("compositionstart");
  for (const each of ["n", "ni"]) ben.compose("compositionupdate", each);
}
function ends(ben: TestPage, word: string) {
  ben.compose("compositionupdate", word);
  ben.compose("compositionend", word);
}
const later = () => vi.advanceTimersByTime(0);
const word = (ben: TestPage, text = "日") => {
  begins(ben);
  ends(ben, text);
  later();
};
/** The page and what is selected in it. */
const page = ({ shown, editor }: TestPage) => {
  const { anchor, head } = editor.getSelectionRange()!;
  return [shown, anchor.offset, head.offset];
};
const accepted = (lines: ReadonlyArray<string>) =>
  lines.map((line) => line.replaceAll(/\[[^\]]*\]|[{}]/gu, ""));
const rejected = (lines: ReadonlyArray<string>) =>
  lines.map((line) => line.replaceAll(/\{[^}]*\}|[[\]]/gu, ""));

const LINES = ["Plain line", "End"];
describe("a word that is composed without the turn", () => {
  it.each([
    ["at the cursor", 10, 10, "Plain line日"],
    ["over what is selected", 8, 10, "Plain li日"],
    ["over what is selected backwards", 10, 8, "Plain li日"],
  ])("goes in %s, and the page has none of it before", async (_, from, to, says) => {
    const { ben, server, ends: pauses, rest } = writing(LINES);
    ben.select(0, from, to);
    word(ben);
    expect([page(ben), inFile(server)]).toEqual([
      ["", from, to],
      ["Plain line", "End"],
    ]);
    await rest(HOLD_MS + 10);
    expect([ben.drafts, inFile(server)]).toEqual([[says], ["Plain line", "End"]]);
    await pauses();
    expect([ben.drafts, accepted(inFile(server)), rejected(inFile(server))]).toEqual([
      [],
      [says, "End"],
      ["Plain line", "End"],
    ]);
  });
  it("is an edit, and undone as one, when the turn comes soon", async () => {
    const { ben, server, ends: pauses } = writing(LINES);
    ben.select(0, 8, 10);
    word(ben);
    ben.press("z");
    await pauses();
    expect([ben.drafts, inFile(server)]).toEqual([[], ["Plain li日z", "End"]]);
    // The letter, and then the word with what it replaced.
    for (let i = 0; i < 2; i += 1) ben.session.undo();
    ben.go();
    expect(inFile(server)).toEqual(["Plain line", "End"]);
  });
  it("has the keys behind it, on the card too", async () => {
    const { ben, rest } = writing(LINES);
    ben.select(0, 8, 10);
    word(ben);
    ben.press("z");
    await rest(HOLD_MS + 10);
    word(ben, "本");
    ben.press("y");
    await rest(HOLD_MS + 10);
    expect(ben.drafts).toEqual(["Plain li日z本y"]);
  });
  it("changes nothing on the card when they cancel it there", async () => {
    const { ben, rest } = writing(LINES);
    ben.select(0, 8, 10);
    word(ben);
    await rest(HOLD_MS + 10);
    word(ben, "");
    expect([ben.drafts, page(ben)]).toEqual([["Plain li日"], ["", 8, 10]]);
    word(ben, "本");
    ben.press("z");
    await rest(HOLD_MS + 10);
    expect([ben.drafts, page(ben)]).toEqual([["Plain li日本z"], ["", 8, 10]]);
  });
  it("tells nobody that the cursor moved in it", async () => {
    const { ben } = writing(LINES);
    const tells = vi.spyOn(ben.session, "tell");
    ben.select(0, 8, 10);
    vi.advanceTimersByTime(PAUSE_MS);
    const { length } = tells.mock.calls;
    begins(ben);
    vi.advanceTimersByTime(PAUSE_MS);
    expect(tells.mock.calls.length).toBe(length);
  });
  it("changes nothing when they cancel it", async () => {
    const { ben, server, ends: pauses } = writing(LINES);
    ben.select(0, 8, 10);
    word(ben, "");
    expect(page(ben)).toEqual(["", 8, 10]);
    await pauses();
    expect([page(ben), ben.drafts, inFile(server)]).toEqual([
      ["", 8, 10],
      [],
      ["Plain line", "End"],
    ]);
    ben.press("z");
    ben.go();
    expect(inFile(server)).toEqual(["Plain liz", "End"]);
  });
  it("goes in once it is whole when the turn comes in the middle of it", async () => {
    const { ben, server, ends: pauses, rest } = writing(LINES);
    ben.select(0, 8, 10);
    begins(ben);
    await pauses();
    expect([ben.shown, inFile(server)]).toEqual(["ni", ["Plain line", "End"]]);
    ends(ben, "日");
    later();
    await rest();
    expect([ben.shown, ben.drafts, inFile(server)]).toEqual(["", [], ["Plain li日", "End"]]);
  });
  it("goes with the keys that waited before it, however long it takes", async () => {
    const { ben, rest } = writing(LINES);
    ben.click(0, 10);
    ben.press("a");
    begins(ben);
    await rest(HOLD_MS * 2);
    expect([ben.shown, ben.drafts]).toEqual(["ni", []]);
    ends(ben, "日");
    later();
    await rest();
    expect([ben.shown, ben.drafts]).toEqual(["", ["Plain linea日"]]);
  });
  it.each(["a word", "keys"])(
    "stays on a card when someone else wrote there, as %s",
    async (what) => {
      const { ben, ada, server, ends: pauses } = writing(LINES);
      ben.select(0, 8, 10);
      if (what === "keys") ben.press("日");
      else begins(ben);
      ada.type(0, "So ");
      ada.push();
      ben.go();
      if (what !== "keys") {
        ends(ben, "日");
        later();
      }
      await pauses();
      expect([page(ben), ben.drafts, inFile(server)]).toEqual([
        ["", 11, 13],
        ["Plain li日"],
        ["So Plain line", "End"],
      ]);
    },
  );
  it("is there again when they close the document, and not before it is whole", () => {
    const { ben, server } = writing(LINES);
    ben.select(0, 8, 10);
    word(ben);
    begins(ben);
    const again = new TestPage(server, "ben", [ben.close()]);
    expect([again.drafts, again.texts, inFile(server)]).toEqual([
      ["Plain li日"],
      ["Plain line", "End"],
      ["Plain line", "End"],
    ]);
  });
  it("goes in the place of a word that they compose again", async () => {
    const { ben, server, ends: pauses } = writing(LINES);
    ben.click(0, 10);
    ben.composeAgain(0, 6, 10);
    ends(ben, "lion");
    later();
    await pauses();
    expect([ben.shown, inFile(server)]).toEqual(["", ["Plain lion", "End"]]);
  });
});

describe("one key can end a word and begin the next", () => {
  /** The next one begins before the page is drawn anew. */
  const both = (ben: TestPage) => {
    begins(ben);
    ends(ben, "가");
    begins(ben);
  };
  it("and both are in one place, with the turn in between", async () => {
    const { ben, server, ends: pauses, rest } = writing(LINES);
    ben.select(0, 8, 10);
    both(ben);
    later();
    expect(ben.shown).toBe("ni");
    await pauses();
    expect(inFile(server)).toEqual(["Plain line", "End"]);
    ends(ben, "나");
    ben.press("z");
    await rest();
    expect([ben.shown, ben.drafts, inFile(server)]).toEqual(["", [], ["Plain li가나z", "End"]]);
  });
  it("and on the card", async () => {
    const { ben, rest } = writing(LINES);
    ben.select(0, 8, 10);
    both(ben);
    ends(ben, "나");
    later();
    expect(page(ben)).toEqual(["", 8, 10]);
    await rest(HOLD_MS + 10);
    expect(ben.drafts).toEqual(["Plain li가나"]);
  });
});

describe("the browser can leave a word off without saying so", () => {
  const over = (ben: TestPage) => ben.selectOver({ at: 0, offset: 3 }, { at: 1, offset: 1 });
  it.each(["", "日"])("and what they write then is there, after %j", async (first) => {
    const { ben, server, ends: pauses } = writing(LINES);
    over(ben);
    begins(ben);
    // It begins once more where it had put the letters.
    if (first !== "") word(ben, first);
    for (const key of "ab") ben.press(key);
    expect(ben.shown).toBe("");
    await pauses();
    expect([ben.drafts, inFile(server)]).toEqual([[], [`Pla${first}abnd`]]);
  });
  it("also with the turn", async () => {
    const { ben, does, ada, rest, server, ends: pauses } = writing(LINES);
    ben.click(0, 0);
    ben.press("x");
    await pauses();
    ben.compose("compositionstart");
    ben.press("y");
    does(() => ada.type(1, "The "));
    await rest();
    expect([ben.texts, inFile(server)]).toEqual([
      ["xyPlain line", "The End"],
      ["xyPlain line", "The End"],
    ]);
  });
});
