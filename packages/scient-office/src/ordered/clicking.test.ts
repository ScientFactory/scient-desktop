import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { inFile, TestPage, withPage, writing } from "./testPage.ts";
import { HOLD_MS } from "./turn.ts";

// Someone types without the turn, goes somewhere else before that went in, and types on there.

beforeEach(() => {
  vi.useFakeTimers();
  withPage();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LINES = ["End 30 days", "Dose 5 mg"];
const keys = (ben: TestPage, text: string) => {
  for (const key of text) ben.press(key);
};
const point = (ben: TestPage, at: number, offset: number) => ({
  blockId: ben.engine.place(at),
  offset,
});
/** The ways to select something in a paragraph. */
const WAYS: ReadonlyArray<
  readonly [string, (ben: TestPage, at: number, start: number, end: number) => void]
> = [
  [
    "with the mouse",
    (ben, at, start, end) => {
      ben.clickWithMouse(at, start);
      ben.select(at, start, end);
    },
  ],
  ["by the page itself", (ben, at, start, end) => ben.select(at, start, end)],
  [
    "with a command",
    (ben, at, start, end) =>
      void ben.editor.exec({
        type: "setSelection",
        range: { anchor: point(ben, at, start), head: point(ben, at, end) },
      } as { readonly type: string }),
  ],
];
const [[, selects]] = WAYS as [(typeof WAYS)[number]];
const accepted = (lines: ReadonlyArray<string>) =>
  lines.map((line) => line.replaceAll(/\[[^\]]*\]|[{}]/gu, ""));

describe.each(WAYS)("what is selected %s while letters wait", (_, goes) => {
  it.each([
    ["behind them", 0, "Test ", [4, 6], "9", "Test End 9 days"],
    ["backwards", 0, "Test ", [6, 4], "9", "Test End 9 days"],
    ["in front of them", 11, " on", [4, 6], "9", "End 9 days on"],
    ["at a cursor", 0, "Test ", [6, 6], "1", "Test End 301 days"],
  ] as const)("%s has what comes next", async (_where, from, first, [start, end], next, says) => {
    for (const isLate of [false, true]) {
      const { ben, server, rest, ends } = writing(LINES);
      ben.click(0, from);
      keys(ben, first);
      goes(ben, 0, start, end);
      keys(ben, next);
      expect(ben.texts[0]).toBe(LINES[0]);
      if (isLate) await rest(HOLD_MS + 10);
      expect(inFile(server)).toEqual(LINES);
      await ends();
      expect([ben.drafts, accepted(inFile(server))]).toEqual([[], [says, LINES[1]]]);
    }
  });
  // Two cards about one word never go in, so this is about the turn alone.
  it.each([
    ["right behind them", 4, "~", [4, 6], "End ~9 days"],
    ["right in front of them", 6, "~", [4, 6], "End 9~ days"],
    ["where they are already", 11, "~", [11, 11], "End 30 days~9"],
  ] as const)(
    "%s has it too when the turn comes soon",
    async (_where, from, first, [start, end], says) => {
      const { ben, server, ends } = writing(LINES);
      ben.click(0, from);
      keys(ben, first);
      goes(ben, 0, start, end);
      keys(ben, "9");
      await ends();
      expect([ben.drafts, inFile(server)[0]]).toEqual([[], says]);
    },
  );
  it("is selected when the turn comes before the next key", async () => {
    const { ben, server, ends } = writing(LINES);
    ben.click(0, 0);
    keys(ben, "Test ");
    goes(ben, 0, 4, 6);
    await ends();
    const { anchor, head } = ben.editor.getSelectionRange()!;
    expect([anchor.offset, head.offset]).toEqual([9, 11]);
    keys(ben, "9");
    ben.go();
    expect(inFile(server)[0]).toBe("Test End 9 days");
  });
});

describe("where someone went while letters wait", () => {
  it("is one place after the other, each a step to undo", async () => {
    const { ben, server, ends } = writing(LINES);
    ben.click(0, 0);
    keys(ben, "a ");
    selects(ben, 0, 4, 6);
    keys(ben, "12");
    ben.press("Backspace");
    keys(ben, "5");
    selects(ben, 1, 5, 6);
    keys(ben, "7");
    await ends();
    expect([ben.drafts, inFile(server)]).toEqual([[], ["a End 15 days", "Dose 7 mg"]]);
    ben.session.undo();
    ben.go();
    expect(inFile(server)).toEqual(["a End 15 days", "Dose 5 mg"]);
  });
  it.each([true, false])(
    "is on a card when their own letters changed that, key first: %s",
    async (isFirst) => {
      const { ben, server, gives } = writing(LINES);
      ben.click(0, 5);
      keys(ben, "x");
      selects(ben, 0, 4, 6);
      if (isFirst) keys(ben, "9");
      gives();
      if (!isFirst) keys(ben, "9");
      ben.go();
      expect([ben.drafts, inFile(server)[0]]).toEqual([["End 9 days"], "End 3x0 days"]);
    },
  );
  /** When the turn comes, and how long they wait before and after that. */
  const TIMES = [
    ["after the next key", 0, null],
    ["just before the next key", 0, 100],
    ["long before the next key", 0, HOLD_MS + 600],
    ["late, and just before the next key", HOLD_MS + 600, 100],
    ["late, and long before the next key", HOLD_MS + 600, HOLD_MS + 600],
  ] as const;
  const DAYS = ["End 130 days", "Dose 5 mg"];
  /** They write 5 over one digit, go somewhere, and write 9 there. */
  const twice = async (
    [, before, after]: (typeof TIMES)[number],
    digit: number,
    goes: (ben: TestPage) => void,
    isSuggesting = false,
  ) => {
    const { ben, server, gives, rest } = writing(DAYS);
    ben.isSuggesting = isSuggesting;
    ben.select(0, 4 + digit, 5 + digit);
    keys(ben, "5");
    goes(ben);
    if (before > 0) await rest(before);
    if (after === null) keys(ben, "9");
    gives();
    if (after !== null) {
      await rest(after);
      keys(ben, "9");
    }
    ben.go();
    await rest(HOLD_MS + 600);
    ben.go();
    return { ben, server, drafts: ben.drafts, file: inFile(server)[0]! };
  };
  const all = <T>(others: ReadonlyArray<T>) =>
    TIMES.flatMap((time) => others.map((other) => [time[0], other, time] as const));
  describe.each([false, true])("when they changed a part of it, suggesting: %s", (isSuggesting) => {
    it.each(all([0, 1, 2]))(
      "is on a card when the turn comes %s, digit %i",
      async (_when, digit, time) => {
        const selects130 = (ben: TestPage) => selects(ben, 0, 4, 7);
        const { file, drafts } = await twice(time, digit, selects130, isSuggesting);
        const says = ["End 530 days", "End 150 days", "End 135 days"][digit];
        expect([accepted([file]), drafts]).toEqual([[says], ["End 9 days"]]);
      },
    );
    it.each(all([4, 5, 6, 7]))(
      "goes in beside a letter that is still there when the turn comes %s, at %i",
      async (_when, at, time) => {
        const clicks = (ben: TestPage) => ben.click(0, at);
        const { file, drafts } = await twice(time, 1, clicks, isSuggesting);
        // Late all of the number is replaced, and no letter in it is still there.
        const isCard = time[1] > 0 && (at === 5 || at === 6);
        const says = ["End 9150 days", "End 1950 days", "End 1590 days", "End 1509 days"][at - 4];
        const card = at === 5 ? "End 1930 days" : "End 1390 days";
        expect([accepted([file]), drafts]).toEqual(
          isCard ? [["End 150 days"], [card]] : [[says], []],
        );
      },
    );
  });
  it.each(all([0, 1]))(
    "is on a card when that was at an end of what they selected in two lines, %s, end %i",
    async (_when, end, time) => {
      const { file, server, drafts } = await twice(time, 1, (ben) =>
        ben.selectOver({ at: 0, offset: 5 + end }, { at: 1, offset: 4 }),
      );
      const isCard = end === 0 || time[1] > 0;
      expect(drafts).toHaveLength(isCard ? 1 : 0);
      expect(accepted([file])).toEqual([isCard ? "End 150 days" : "End 159 5 mg"]);
      expect(inFile(server)).toHaveLength(isCard ? 2 : 1);
    },
  );
  it("goes into the document again once they moved the cursor after that", async () => {
    const { ben, server, gives, rest } = writing(DAYS);
    ben.select(0, 5, 6);
    keys(ben, "5");
    selects(ben, 0, 4, 7);
    gives();
    await rest(HOLD_MS + 600);
    // It is the same place, but now they saw what is there.
    selects(ben, 0, 4, 7);
    keys(ben, "9");
    ben.go();
    expect([ben.drafts, inFile(server)[0]]).toEqual([[], "End 9 days"]);
  });
  it("is a card of its own when it is the same again", async () => {
    const { ben, server, rest, ends } = writing(LINES);
    for (const key of "59") {
      selects(ben, 0, 4, 6);
      keys(ben, key);
    }
    await rest(HOLD_MS + 10);
    await ends();
    expect([ben.drafts, inFile(server)]).toEqual([["End 5 days", "End 9 days"], LINES]);
  });
  it("is on a card when someone else changed that, and only that", async () => {
    const { ben, ada, server, ends } = writing(LINES);
    ben.click(0, 0);
    keys(ben, "Test ");
    selects(ben, 1, 5, 6);
    keys(ben, "9");
    ada.type(1, "The ");
    ada.push();
    ben.go();
    await ends();
    expect([ben.drafts, inFile(server)]).toEqual([
      ["Dose 9 mg"],
      ["Test End 30 days", "The Dose 5 mg"],
    ]);
  });
  it("is there again when the window closes", () => {
    const { ben, server } = writing(LINES);
    ben.click(0, 0);
    keys(ben, "Test ");
    selects(ben, 0, 4, 6);
    keys(ben, "9");
    const again = new TestPage(server, "ben", [ben.close()]);
    expect([again.drafts, inFile(server)]).toEqual([["Test End 30 days", "End 9 days"], LINES]);
  });
  it("is right for suggestions too", async () => {
    const { ben, server, ends } = writing(LINES);
    ben.isSuggesting = true;
    ben.click(0, 0);
    keys(ben, "Test ");
    selects(ben, 0, 4, 6);
    keys(ben, "9");
    await ends();
    expect([ben.drafts, accepted(inFile(server))[0]]).toEqual([[], "Test End 9 days"]);
  });
});
