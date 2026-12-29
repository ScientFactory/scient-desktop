import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { DECISIONS, desk, inFile, marked, TestPage, withPage } from "./testPage.ts";
import { TestWindow } from "./testRoom.ts";
import { HOLD_MS, PAUSE_MS } from "./turn.ts";
import { LOST_MS } from "./turns.ts";

// What the independent review of 24 December found, with what has to go on working beside each.

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("1: undo and redo after the editor was let go of", () => {
  const WAYS = ["undo", "redo"] as const;
  /** Ben has done something he can take back, or make again. */
  const ready = (way: (typeof WAYS)[number]) => {
    const all = desk(["10 mg", "B"]);
    all.ben.take();
    all.ben.type("X");
    all.ben.go();
    if (way === "redo") all.ben.session.undo();
    all.ben.go();
    return all;
  };
  it.each(WAYS.flatMap((way) => [true, false].map((isAway) => ({ way, isAway }))))(
    "leaves another's edit alone: $way, let go of meanwhile: $isAway",
    ({ way, isAway }) => {
      const { ben, ada, server, does } = ready(way);
      if (isAway) ben.detach();
      does(() => ada.type(1, "A"));
      ben.pull();
      if (isAway) ben.attach();
      ben.take();
      ben.go();
      const first = way === "undo" ? "X10 mg" : "10 mg";
      expect([ben.session.canUndo(), ben.session.canRedo()]).toEqual([false, false]);
      expect(ben.session[way]()).toBe(false);
      ben.go();
      expect([ben.texts, inFile(server)]).toEqual([
        [first, "AB"],
        [first, "AB"],
      ]);
    },
  );
  it.each(WAYS)("still works when nobody else did anything: %s", (way) => {
    const { ben, server } = ready(way);
    ben.detach();
    ben.attach();
    ben.take();
    expect(ben.session[way]()).toBe(true);
    ben.go();
    expect(inFile(server)).toEqual([way === "undo" ? "10 mg" : "X10 mg", "B"]);
  });
  it("takes back what an agent did meanwhile, and then one's own", () => {
    const { ben, server } = ready("undo");
    const agent = new TestWindow(server, "agent");
    ben.go();
    ben.detach();
    vi.advanceTimersByTime(PAUSE_MS);
    agent.type(1, "A");
    agent.push();
    ben.pull();
    ben.attach();
    ben.take();
    ben.go();
    ben.session.undo();
    ben.go();
    expect(inFile(server)).toEqual(["X10 mg", "B"]);
    ben.session.undo();
    ben.go();
    expect(inFile(server)).toEqual(["10 mg", "B"]);
  });
  it("forgets what did not go in while nobody saw it", () => {
    const { ben, ada, server, wait } = ready("undo");
    ben.type("Y");
    ben.cut();
    ben.detach();
    wait(5000);
    ada.take();
    wait(5000);
    ada.type(1, "A");
    ada.push();
    ben.back();
    ben.attach();
    ben.take();
    ben.go();
    expect([ben.drafts, ben.session.canUndo()]).toEqual([["YX10 mg"], false]);
    ben.session.undo();
    ben.go();
    expect(inFile(server)).toEqual(["X10 mg", "AB"]);
  });
});

describe("2 and 3: a decision that waits is about what was on the screen", () => {
  const WAYS = ["accept", "reject"] as const;
  /** Ada suggests, Ben sees it and decides, and she does more before the turn is his. */
  const decided = (
    lines: string[],
    first: (ada: TestWindow) => unknown,
    how: keyof typeof DECISIONS,
    way: (typeof WAYS)[number],
    then?: (ada: TestWindow) => unknown,
  ) => {
    const { server, ada, ben, does, writes, wait } = desk(lines);
    does(() => first(ada));
    ben.go();
    vi.advanceTimersByTime(100);
    const pauses = writes();
    const keys = ben.editor.getReviewItems!().map(({ key }) => key);
    DECISIONS[how]!(ben, way, keys);
    if (then !== undefined) {
      then(ada);
      ada.push();
      ben.go();
    }
    pauses();
    ben.go();
    wait(PAUSE_MS);
    ben.go();
    return { server, ben, file: inFile(server) };
  };
  const replace = (ada: TestWindow) => ada.propose(0, 0, 1, "2");
  const grow = (ada: TestWindow) => ada.propose(0, 2, 3, "5");
  const zero = (ada: TestWindow) => ada.propose(0, 6, 6, "0");
  const more = (ada: TestWindow) => ada.propose(0, 7, 7, "0");

  const ALL = Object.keys(DECISIONS).flatMap((how) => WAYS.map((way) => ({ how, way })));
  it.each(ALL)("leaves a replacement that grew: $way $how", ({ how, way }) => {
    const { server, ben, file } = decided(["10 mg"], replace, how, way, grow);
    expect([file, ben.marked]).toEqual([["[1]{2}[0]{5} mg"], ["[1]{2}[0]{5} mg"]]);
    expect(ben.told).toHaveLength(1);
    server.restart();
    expect(inFile(server)).toEqual(file);
  });
  it.each(ALL)("leaves an insertion that grew: $way $how", ({ how, way }) => {
    const { ben, file } = decided(["Give 1 mg"], zero, how, way, more);
    expect([file, ben.told.length]).toEqual([["Give 1{00} mg"], 1]);
  });
  it.each(ALL)("decides what nobody changed: $way $how", ({ how, way }) => {
    const one = decided(["10 mg"], replace, how === "with keys" ? how : "to all", way);
    expect([one.file, one.ben.told]).toEqual([[way === "accept" ? "20 mg" : "10 mg"], []]);
    const two = decided(["Give 1 mg"], zero, how, way);
    expect([two.file, two.ben.told]).toEqual([[way === "accept" ? "Give 10 mg" : "Give 1 mg"], []]);
  });
  it.each(ALL.filter(({ how }) => how === "to all" || how === "with keys"))(
    "decides the others when one grew: $way $how",
    ({ how, way }) => {
      const both = (ada: TestWindow) => {
        replace(ada);
        ada.propose(1, 0, 4, "Give");
      };
      const { ben, file } = decided(["10 mg", "Take it"], both, how, way, grow);
      expect(file).toEqual(["[1]{2}[0]{5} mg", way === "accept" ? "Give it" : "Take it"]);
      expect(ben.told).toHaveLength(1);
    },
  );
  it.each(WAYS)("leaves a new one elsewhere open, and says nothing of it: %s", (way) => {
    const { ben, file } = decided(["10 mg", "Take it"], replace, "to all", way, (ada) =>
      ada.propose(1, 0, 4, "Give"),
    );
    expect(file).toEqual([way === "accept" ? "20 mg" : "10 mg", "[Take]{Give} it"]);
    expect(ben.told).toEqual([]);
  });
  it("says so when an edit of the number took it in already", () => {
    const { file, ben } = decided(["Give 1 mg"], zero, "on its card", "accept", (ada) =>
      ada.type(0, "5", 5),
    );
    expect([file, ben.told.length]).toEqual([["Give 510 mg"], 1]);
    expect(ben.told[0]).toMatchObject({ isStale: true });
  });
  it.each(ALL)("says that someone else decided first: $way $how", ({ how, way }) => {
    const other = way === "accept" ? "rejectReviewItem" : "acceptReviewItem";
    const { server, ada, ben, does, writes, wait } = desk(["10 mg"]);
    const cat = new TestPage(server, "cat");
    does(() => replace(ada));
    for (const page of [ben, cat]) page.go();
    vi.advanceTimersByTime(100);
    const pauses = writes();
    const keys = ben.editor.getReviewItems!().map(({ key }) => key);
    cat.editor[other](keys[0]!);
    DECISIONS[how]!(ben, way, keys);
    pauses();
    for (let i = 0; i < 12; i += 1) {
      cat.go();
      ben.go();
      wait(PAUSE_MS);
    }
    expect(inFile(server)).toEqual([way === "accept" ? "10 mg" : "20 mg"]);
    expect([cat.told, ben.told]).toMatchObject([[], [{ isStale: true }]]);
  });
  it.each(ALL)("says nothing of what they decided themselves: $way $how", ({ how, way }) => {
    const { server, ada, ben, does, writes, wait } = desk(["10 mg"]);
    does(() => replace(ada));
    ben.go();
    vi.advanceTimersByTime(100);
    const pauses = writes();
    const keys = ben.editor.getReviewItems!().map(({ key }) => key);
    // They cannot see yet that the first one waits.
    DECISIONS[how]!(ben, way, keys);
    DECISIONS["to all"]!(ben, way, keys);
    pauses();
    for (let i = 0; i < 4; i += 1) {
      ben.go();
      wait(PAUSE_MS);
    }
    expect([inFile(server), ben.told]).toEqual([[way === "accept" ? "20 mg" : "10 mg"], []]);
  });
  it("says nothing of that either when the page is still to be painted", () => {
    const { server, ada, ben, does } = desk(["10 mg", "End"]);
    does(() => replace(ada));
    ben.go();
    vi.advanceTimersByTime(100);
    does(() => ada.type(1, "The "));
    // That comes in, and they press twice before it is on the screen.
    ben.take();
    ben.go();
    for (let i = 0; i < 2; i += 1) DECISIONS["to all"]!(ben, "accept", []);
    ben.go();
    expect([inFile(server), ben.told]).toEqual([["20 mg", "The End"], []]);
  });
  it("does not mind other words in the paragraph", () => {
    const { file, ben } = decided(["Give 1 mg now"], zero, "on its card", "accept", (ada) =>
      ada.type(0, "Now ", 0),
    );
    expect([file, ben.told]).toEqual([["Now Give 10 mg now"], []]);
  });
  it("knows a paragraph that is new, moved or gone", () => {
    const split = decided(
      ["One. Give 1 mg"],
      (ada) => ada.propose(0, 11, 11, "0"),
      "to all",
      "accept",
      (ada) => ada.split(0, 5),
    );
    expect([split.file, split.ben.told]).toEqual([["One. ", "Give 10 mg"], []]);
    const gone = decided(["10 mg", "End"], replace, "to all", "accept", (ada) =>
      ada.op({ op: "deleteBlock", blockId: ada.place(0) }),
    );
    expect([gone.file, gone.ben.told]).toMatchObject([["End"], [{ isStale: true }]]);
  });
});

describe("what undo and redo bring is decided only once it was on the screen", () => {
  const LINES = ["Dose [10]{20} mg", "Take [5]{6}"];
  const WAYS = ["accept", "reject"] as const;
  const ALL = Object.keys(DECISIONS).flatMap((how) => WAYS.map((way) => ({ how, way })));
  /** Two suggestions of Ada are on the screen. Ben accepted the first one, and has the turn. */
  const ready = () => {
    const all = desk(["Dose 10 mg", "Take 5"]);
    const { ada, ben, does } = all;
    does(() => ada.propose(0, 5, 7, "20", "ada"));
    does(() => ada.propose(1, 5, 6, "6", "ada"));
    ben.take();
    ben.go();
    vi.advanceTimersByTime(100);
    const keys = ben.editor.getReviewItems!().map(({ key }) => key);
    ben.editor.acceptReviewItem(keys[0]!);
    vi.advanceTimersByTime(100);
    expect(ben.marked).toEqual(["Dose 20 mg", LINES[1]]);
    return { ...all, keys };
  };
  /** How long it takes until the page is painted, and a moment before that. */
  const TIMES = [0, 10, 31, 33];
  it.each(TIMES.flatMap((ms) => ALL.map((each) => ({ ms, ...each }))))(
    "undo, and $ms ms later $way $how",
    ({ ms, how, way }) => {
      const { ben, server, keys } = ready();
      ben.session.undo();
      expect(ben.marked).toEqual(LINES);
      vi.advanceTimersByTime(ms);
      DECISIONS[how]!(ben, way, keys);
      ben.go();
      const [first, second] = [ms > 32, how === "to all" || how === "with keys"];
      expect(inFile(server)).toEqual([
        first ? (way === "accept" ? "Dose 20 mg" : "Dose 10 mg") : LINES[0],
        second ? (way === "accept" ? "Take 6" : "Take 5") : LINES[1],
      ]);
      // They named the one they could not see, or nothing of the kind.
      expect(ben.told).toMatchObject(first || how === "to all" ? [] : [{ isStale: true }]);
    },
  );
  it.each(TIMES.flatMap((ms) => WAYS.map((way) => ({ ms, way }))))(
    "redo, and $ms ms later $way all: nobody else took the first one",
    ({ ms, way }) => {
      const { ben, server } = ready();
      ben.session.undo();
      vi.advanceTimersByTime(100);
      ben.session.redo();
      vi.advanceTimersByTime(ms);
      DECISIONS["to all"]!(ben, way, []);
      ben.go();
      expect(inFile(server)).toEqual(["Dose 20 mg", way === "accept" ? "Take 6" : "Take 5"]);
      expect(ben.told).toEqual([]);
    },
  );
  it.each(WAYS)("two steps at once, and %s by its number", (way) => {
    const { ben, server } = ready();
    ben.take();
    ben.type("X ", 1);
    ben.go();
    vi.advanceTimersByTime(100);
    for (let i = 0; i < 2; i += 1) expect(ben.session.undo()).toBe(true);
    DECISIONS["by its number"]!(ben, way, []);
    ben.go();
    expect([inFile(server), ben.told]).toMatchObject([LINES, [{ isStale: true }]]);
  });
  it("leaves their own suggestion that says something else after undo", () => {
    withPage();
    const { ben, server } = desk(["Dose 10 mg"]);
    ben.isSuggesting = true;
    ben.take();
    ben.select(0, 5, 7);
    ben.press("2");
    ben.press("0");
    ben.go();
    vi.advanceTimersByTime(PAUSE_MS);
    ben.take();
    ben.press("0");
    ben.go();
    expect(ben.marked).toEqual(["Dose {200}[10] mg"]);
    vi.advanceTimersByTime(100);
    const [{ key }] = ben.editor.getReviewItems!() as unknown as [{ key: string }];
    ben.session.undo();
    const [left] = ben.marked;
    expect(left).toBe("Dose {20}[10] mg");
    ben.editor.acceptReviewItem(key);
    ben.editor.exec({ type: "acceptAllRevisions" } as { readonly type: string });
    ben.go();
    expect(inFile(server)).toEqual([left]);
    expect(ben.told).toHaveLength(2);
    vi.advanceTimersByTime(100);
    ben.editor.exec({ type: "acceptAllRevisions" } as { readonly type: string });
    ben.go();
    expect(inFile(server)).toEqual(["Dose 20 mg"]);
  });
  it("tells them when someone else decided what they brought back", () => {
    const { ben, ada, server, keys, does, writes } = ready();
    ben.session.undo();
    ben.go();
    vi.advanceTimersByTime(100);
    const pauses = writes();
    ben.editor.acceptReviewItem(keys[0]!);
    ada.op({ op: "rejectAllRevisions" } as never);
    ada.push();
    ben.go();
    pauses();
    ben.go();
    does(() => {});
    expect([inFile(server), ben.told]).toMatchObject([
      ["Dose 10 mg", "Take 5"],
      [{ isStale: true }],
    ]);
  });
});

describe("4: a window that closes before it hears that something was refused", () => {
  /** Ben types without the turn being his any more, and does not hear what comes of it. */
  const refused = (keys: ReadonlyArray<string>, isHeard = false) => {
    const all = desk(["one", "two"]);
    const { ben, ada, server, wait } = all;
    ben.take();
    ben.go();
    keys.forEach((key, at) => ben.type(key, 0, keys.slice(0, at).join("").length));
    ben.isCut = true;
    ada.hear = () => {};
    server.room.turns.hear(ada.by, { ask: { patient: false } });
    wait(5000);
    ben.deliver();
    if (isHeard) {
      ben.isCut = false;
      ben.pull();
      return { ...all, ben, found: ben.drafts };
    }
    const again = new TestPage(server, "ben", [ben.close()]);
    return { ...all, ben: again, found: again.drafts };
  };
  it("finds the draft that the open window would have", async () => {
    for (const keys of [["first "], ["fir", "st "], ["f", "i", "rst "]]) {
      const [open, closed] = [refused(keys, true), refused(keys)];
      expect([open.found, closed.found]).toEqual([["first one"], ["first one"]]);
      await Promise.resolve();
      expect(closed.ben.told).toHaveLength(1);
      expect(inFile(closed.server)).toEqual(["one", "two"]);
      expect(closed.ben.session.canUndo()).toBe(false);
    }
  });
  it("finds it after the server stopped, too, and when others wrote meanwhile", () => {
    const { server, ben, ada, does } = desk(["one", "two"]);
    ben.take();
    ben.go();
    ben.type("first ");
    ben.isCut = true;
    ada.hear = () => {};
    server.room.turns.hear(ada.by, { ask: { patient: false } });
    server.clock += 5000;
    server.room.turns.tick();
    ben.deliver();
    const left = ben.close();
    server.restart();
    delete (ada as { hear?: unknown }).hear;
    does(() => ada.type(1, "A"));
    expect(new TestPage(server, "ben", [left]).drafts).toEqual(["first one"]);
    expect(inFile(server)).toEqual(["one", "Atwo"]);
  });
  it("does not keep what went in, nor put it in twice", () => {
    const { server, ben } = desk(["one", "two"]);
    ben.take();
    ben.go();
    ben.type("a");
    ben.type("b", 0, 1);
    // The first one is in, and the second never came.
    const [first] = ben.sent.splice(0);
    ben.sent.push(first!);
    ben.isCut = true;
    ben.deliver();
    const again = new TestPage(server, "ben", [ben.close()]);
    server.clock += 5000;
    server.room.turns.tick();
    again.go();
    expect([again.drafts, again.told]).toEqual([[], []]);
    expect(inFile(server)).toEqual(["abone", "two"]);
  });
});

describe("5: the same key twice while the turn is not there", () => {
  const typed = (keys: string, isBusy: boolean) => {
    withPage();
    const all = desk(["1 mg", "B"]);
    const { ben, does, ada, wait, writes } = all;
    does(() => ada.type(1, "A"));
    ben.go();
    ben.caret = { at: 0, offset: 1 };
    const pauses = writes();
    for (const key of keys) ben.press(key);
    if (isBusy) wait(HOLD_MS);
    else pauses();
    ben.go();
    return { ...all, drafts: ben.drafts, file: inFile(all.server) };
  };
  it.each([
    ["00", "100 mg"],
    ["01", "101 mg"],
    ["000", "1000 mg"],
    ["0", "10 mg"],
    ["0110", "10110 mg"],
  ])("keeps each of them: %s", (keys, text) => {
    const beside = typed(keys, true);
    expect([beside.drafts, beside.file[0]]).toEqual([[text], "1 mg"]);
    const inside = typed(keys, false);
    expect([inside.drafts, inside.file[0]]).toEqual([[], text]);
  });
  it("goes on in the draft with keys that do not wait", async () => {
    const { ben } = typed("00", true);
    // Each key of a person is a task of its own.
    await Promise.resolve();
    for (const key of "00") {
      ben.press(key);
      await Promise.resolve();
    }
    expect(ben.drafts).toEqual(["10000 mg"]);
  });
});

describe("6: a window that comes back", () => {
  it("is asked again for the turn that someone waits for", () => {
    for (const isAnswered of [true, false]) {
      const { server, ada, ben, does, wait } = desk(["one", "two"]);
      ben.take();
      ben.go();
      ben.session.turn.touch();
      if (!isAnswered) ben.cut();
      // An agent, or anyone who can wait for a pause.
      const agent = new TestWindow(server, "agent");
      server.room.turns.hear(agent.by, { ask: { patient: true } });
      if (isAnswered) ben.cut();
      wait(LOST_MS - 100);
      ben.session.turn.touch();
      ben.back();
      ben.go();
      expect([ben.session.turn.number !== null, agent.turn]).toEqual([true, null]);
      wait(PAUSE_MS);
      expect([ben.session.turn.number, agent.turn !== null]).toEqual([null, true]);
      void [ada, does];
    }
  });
  it("puts in what it still has, though the turn is not free at once", () => {
    const { server, ada, ben, wait } = desk(["one", "two"]);
    ben.take();
    ben.go();
    ben.cut();
    ben.type("X");
    // Ada gets the turn, and types nothing yet.
    ada.hear = (word) => {
      if ("turn" in word) ada.turn = word.turn;
      else server.room.turns.hear(ada.by, { busy: true });
    };
    server.room.turns.hear(ada.by, { ask: { patient: false } });
    wait(5000);
    expect(ada.turn).not.toBe(null);
    ben.back();
    ben.go();
    expect(ben.session.window!.pending).toHaveLength(1);
    wait(60_000);
    expect(ben.said.at(-1)).toEqual({ ask: { patient: true } });
    server.room.turns.hear(ada.by, { gave: ada.turn! });
    ben.go();
    expect([ben.session.window!.pending, ben.drafts, inFile(server)]).toEqual([
      [],
      [],
      ["Xone", "two"],
    ]);
  });
  it("keeps it as a draft when the document changes before that", () => {
    const { server, ada, ben, wait } = desk(["one", "two"]);
    ben.take();
    ben.go();
    ben.cut();
    ben.type("X");
    ada.hear = (word) => {
      if ("turn" in word) ada.turn = word.turn;
      else server.room.turns.hear(ada.by, { busy: true });
    };
    server.room.turns.hear(ada.by, { ask: { patient: false } });
    wait(5000);
    ben.back();
    ben.go();
    ada.without(() => ada.type(1, "A"));
    ada.push();
    ben.go();
    expect([ben.drafts, ben.session.window!.pending, inFile(server)]).toEqual([
      ["Xone"],
      [],
      ["one", "Atwo"],
    ]);
  });
  it("is asked again when it said it was busy and then nothing for long", () => {
    const { server, ada, wait } = desk(["one", "two"]);
    ada.take();
    const asked: number[] = [];
    ada.hear = (word) => {
      if (!("give" in word)) return;
      asked.push(server.clock);
      server.room.turns.hear(ada.by, { busy: true });
    };
    server.room.turns.hear("ben.1", { ask: { patient: true } });
    for (let i = 0; i < 60; i += 1) wait(1000);
    expect(asked.length).toBeGreaterThan(1);
    expect(marked(server.pkg)).toEqual(["one", "two"]);
  });
});

describe("an editor that is let go of while something waits", () => {
  /** Ada goes on writing, and Ben does something that has to wait. */
  const waiting = (act: (page: TestPage) => unknown) => {
    withPage();
    const all = desk(["10 mg", "B"]);
    const { ben, does, ada, writes } = all;
    does(() => ada.propose(0, 0, 1, "2"));
    ben.go();
    vi.advanceTimersByTime(100);
    const pauses = writes();
    ben.caret = { at: 1, offset: 0 };
    act(ben);
    return { ...all, pauses };
  };
  const keys = (page: TestPage) => {
    page.press("0");
    page.press("0");
  };
  it("keeps the letters as a draft, once, and does nothing later", () => {
    const { ben, pauses, wait, server } = waiting(keys);
    ben.detach();
    pauses();
    wait(10_000);
    ben.attach();
    ben.go();
    wait(10_000);
    expect([ben.drafts, inFile(server)]).toEqual([["00B"], ["[1]{2}0 mg", "B"]]);
  });
  it("keeps them when it closes for good", () => {
    const { ben, server } = waiting(keys);
    const next = new TestPage(server, "ben", [ben.close()]);
    expect([next.drafts, inFile(server)]).toEqual([["00B"], ["[1]{2}0 mg", "B"]]);
  });
  it("decides nothing after that, and says so", () => {
    for (const how of Object.keys(DECISIONS)) {
      const { ben, pauses, wait, server } = waiting((page) =>
        DECISIONS[how]!(
          page,
          "accept",
          page.editor.getReviewItems!().map(({ key }) => key),
        ),
      );
      ben.detach();
      pauses();
      ben.attach();
      ben.go();
      wait(10_000);
      ben.go();
      expect([ben.told.length, inFile(server)]).toEqual([1, ["[1]{2}0 mg", "B"]]);
    }
  });
  it("keeps the words of a comment", () => {
    const { ben } = waiting(({ editor }) =>
      editor.exec({ type: "addComment", text: "Why 2?" } as never),
    );
    ben.detach();
    ben.attach();
    expect([ben.drafts, ben.told.length]).toEqual([["Why 2?"], 1]);
  });
  it("hears again after a word that was being composed", () => {
    const { ben, does, ada, pauses } = waiting(() => {});
    pauses();
    does(() => ada.type(1, "A"));
    ben.compose("compositionstart");
    ben.go();
    expect(ben.texts[1]).toBe("B");
    ben.detach();
    ben.attach();
    expect(ben.texts[1]).toBe("AB");
    does(() => ada.type(1, "A"));
    ben.go();
    expect(ben.texts[1]).toBe("AAB");
  });
});

describe("what was written and did not go in", () => {
  it("stays when a comment has to wait and its place changes", () => {
    const { ben, does, writes, ada } = desk(["10 mg", "B"]);
    does(() => {});
    const pauses = writes();
    ben.editor.exec({ type: "addComment", text: "Why 10?" } as never);
    vi.advanceTimersByTime(HOLD_MS);
    ada.type(0, "5");
    ada.push();
    ben.go();
    pauses();
    ben.go();
    expect([ben.drafts, ben.told.length]).toEqual([["Why 10?"], 1]);
  });
  it("is found though its paragraph never comes back", () => {
    const { server, ben } = desk(["one", "two"]);
    ben.take();
    ben.type("first ");
    const left = ben.close();
    const waiting = left.waiting.map((each) => ({ ...each, seen: "ada.9:9" }));
    const next = new TestPage(server, "ben", [{ ...left, waiting }]);
    expect(next.drafts).toEqual(["first one"]);
  });
});

it("decides nothing that came back with a refusal, before it is on the screen", async () => {
  const { server, ada, ben: first, does } = desk(["Dose 10 mg", "B"]);
  does(() => ada.propose(0, 5, 7, "20", "ada"));
  first.go();
  first.take();
  // This takes 20 first, but the server never hears of it.
  first.isCut = true;
  first.replace(0, 7, 9, "30");
  const ben = new TestPage(server, "ben", [first.close()]);
  expect(ben.marked[0]).toBe("Dose 30 mg");
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    server.clock += ms;
    server.room.turns.tick();
  };
  await wait(100);
  for (let i = 0; i < 2; i += 1) {
    server.restart();
    ben.session.lost();
    ben.back();
  }
  expect([ben.marked[0], ben.drafts]).toEqual(["Dose [10]{20} mg", ["Dose 30 mg"]]);
  const reject = async () => {
    DECISIONS["to all"]!(ben, "reject", []);
    await wait(PAUSE_MS);
    ben.go();
    return inFile(server)[0];
  };
  expect(await reject()).toBe("Dose [10]{20} mg");
  // Now they have seen it.
  expect(await reject()).toBe("Dose 10 mg");
});
