import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { desk, inFile, marked, TestPage, withPage } from "./testPage.ts";
import { wordsIn } from "./drafts.ts";
import { suggestionsIn } from "./suggestions.ts";
import { elements, REVISION, TestWindow } from "./testRoom.ts";
import { HOLD_MS, PAUSE_MS } from "./turn.ts";
import { ANSWER_MS } from "./turns.ts";
import type { WordLeft } from "./window.ts";

// What someone wrote while the turn was not theirs: `[gone]{new}` once it is a suggestion.

beforeEach(() => {
  vi.useFakeTimers();
  withPage();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LINES = ["Dose 10 mg", "End"];
type Desk = ReturnType<typeof desk>;

/** Ada writes, and Ben types beside her until his letters are a draft. */
async function beside(write: (ben: TestPage) => void, lines: ReadonlyArray<string> = LINES) {
  const all = busy(desk(lines));
  write(all.ben);
  await rest(all, HOLD_MS + 10);
  return all;
}
/** Ada's window has the turn, and says so to whoever asks, until she pauses. */
function busy(all: Desk) {
  const free = all.writes();
  let isWriting = true;
  const wait = (ms: number) => {
    if (isWriting) all.server.room.turns.hear(all.ada.by, { busy: true });
    all.wait(ms);
  };
  const pauses = () => {
    isWriting = false;
    free();
  };
  return { ...all, wait, pauses };
}
/** Some time goes by, and what was sent arrives. */
async function rest({ ben, wait }: Pick<Desk, "ben" | "wait">, ms = PAUSE_MS + 10) {
  wait(ms);
  await vi.advanceTimersByTimeAsync(0);
  ben.go();
  await vi.advanceTimersByTimeAsync(0);
}
const press =
  (text: string, at = 0, offset = 0) =>
  (ben: TestPage) => {
    ben.click(at, offset);
    for (const key of text) ben.press(key);
  };
const dose =
  (text = "20", end = 7) =>
  (ben: TestPage) =>
    void ben.replace(0, 5, end, text);
const waiting = ({ session }: TestPage) =>
  (session.window?.drafts ?? []).map(({ text, waits }) => [text, waits === true]);

describe("what someone writes without the turn", () => {
  it("is a suggestion of theirs once the other one pauses, and saved as one", async () => {
    const all = await beside(press("now ", 0, 5));
    const { ben, server, ada, pauses } = all;
    expect([waiting(ben), inFile(server)]).toEqual([[["Dose now 10 mg", true]], LINES]);
    ada.type(1, "The ");
    ada.push();
    await rest(all);
    expect([waiting(ben), inFile(server)]).toEqual([
      [["Dose now 10 mg", true]],
      ["Dose 10 mg", "The End"],
    ]);
    pauses();
    await rest(all, 0);
    expect([ben.drafts, ben.told]).toEqual([[], []]);
    expect([ben.marked, inFile(server)]).toEqual([
      ["Dose {now }10 mg", "The End"],
      ["Dose {now }10 mg", "The End"],
    ]);
  });
  it("is one replacement if it took the place of something", async () => {
    const all = await beside(dose());
    all.pauses();
    await rest(all);
    expect(inFile(all.server)).toEqual(["Dose [10]{20} mg", "End"]);
    const { server, ada } = all;
    ada.pull();
    ada.take();
    expect(marked(ada.pkg)[0]).toBe("Dose [10]{20} mg");
    expect(server.taken).toHaveLength(1);
  });
  it("is one replacement, key by key, while the page still has it selected", async () => {
    const all = await beside((ben) => {
      ben.select(0, 5, 7);
      for (const key of "250") ben.replace(0, 5, 7, key);
    });
    expect(waiting(all.ben)).toEqual([["Dose 250 mg", true]]);
    all.ben.replace(0, 5, 7, "0");
    expect(waiting(all.ben)).toEqual([["Dose 2500 mg", true]]);
    await rest(all);
    all.pauses();
    await rest(all, 0);
    expect([all.ben.drafts, inFile(all.server)]).toEqual([[], ["Dose [10]{2500} mg", "End"]]);
  });
  it.each([
    ["the page asks what can be done", (ben: TestPage) => ben.editor.can({ type: "toggleBold" })],
    ["a command is tried", (ben: TestPage) => ben.editor.exec({ type: "toggleBold" })],
    [
      "the page reads what changed",
      (ben: TestPage) => {
        ben.isChanged = true;
        ben.editor.snapshot();
      },
    ],
  ] as const)("is one edit, also if %s before the last letter is in", async (_, ask) => {
    const all = await beside(press("no", 0, 5));
    all.ben.typeSoon("w");
    ask(all.ben);
    expect([waiting(all.ben), all.ben.texts, all.ben.told]).toEqual([
      [["Dose now10 mg", true]],
      LINES,
      [],
    ]);
  });
  it("goes in where it was typed after a decision that waited before it", async () => {
    const all = desk(["Dose 10 mg", "End"]);
    const { ada, ben } = all;
    ada.take();
    ada.propose(0, 0, 0, "so ", "Ada");
    ada.push();
    ben.go();
    expect(ben.marked[0]).toBe("{so }Dose 10 mg");
    const free = all.writes();
    ben.editor.rejectReviewItem(ben.editor.getReviewItems!()[0]!.key);
    press("w ")(ben);
    // What is selected moves with the letters that go from in front of it.
    ben.select(0, 8, 10);
    ben.press("9");
    expect(ben.marked[0]).toBe("{so }Dose 10 mg");
    free();
    await rest(all);
    expect([ben.marked[0], ben.drafts, ben.told]).toEqual(["w Dose 9 mg", [], []]);
    expect(inFile(all.server)[0]).toBe("w Dose 9 mg");
  });
  it.each([
    ["at the start", "so ", 0, 0, false, "w Dose 10 mg"],
    ["at the start, and then over 10", "so ", 0, 0, true, "w Dose 9 mg"],
    ["in front of 10", "so ", 0, 8, true, "Dose w 9 mg"],
    ["behind 10", "so ", 0, 10, true, "Dose 9w  mg"],
    ["at the end", "so ", 0, 13, false, "Dose 10 mgw "],
    ["at the end, and then over 10", "so ", 0, 13, true, "Dose 9 mgw "],
    ["at the end, which goes", " so", 10, 13, true, "Dose 9 mgw "],
  ] as const)(
    "goes in where it was typed after a no that waited: %s",
    async (_where, text, to, from, isMore, says) => {
      const all = desk(["Dose 10 mg", "End"]);
      const { ada, ben } = all;
      ada.take();
      ada.propose(0, to, to, text, "Ada");
      ada.push();
      ben.go();
      const free = all.writes();
      ben.editor.rejectReviewItem(ben.editor.getReviewItems!()[0]!.key);
      press("w ", 0, from)(ben);
      if (isMore) {
        const at = ben.texts[0]!.indexOf("10");
        ben.select(0, at, at + 2);
        ben.press("9");
      }
      free();
      await rest(all);
      expect([inFile(all.server)[0], ben.drafts, ben.told]).toEqual([says, [], []]);
    },
  );
  it("is not touched while the page is only drawn", async () => {
    const all = await beside(press("no", 0, 5));
    all.ben.typeSoon("w");
    const before = all.ben.session.window!.drafts;
    all.ben.editor.snapshot();
    expect(all.ben.session.window!.drafts).toBe(before);
    all.ben.editor.surface!.flushPendingInput();
    expect([waiting(all.ben), all.ben.texts]).toEqual([[["Dose now10 mg", true]], LINES]);
  });
  it.each([
    ["a digit more", "10 mg", [2, 2, "0"], "100 mg", "[10]{100} mg"],
    ["a decimal", "10.5 mg", [3, 4, "25"], "10.25 mg", "[10.5]{10.25} mg"],
    ["a minus", "10 mg", [0, 0, "-"], "-10 mg", "[10]{-10} mg"],
    ["a letter in a word", "Tken twice", [1, 1, "a"], "Taken twice", "T{a}ken twice"],
    ["another end of a word", "A cat, too", [2, 5, "car"], "A car, too", "A [cat]{car}, too"],
    ["a word more", "Take one", [5, 5, "only "], "Take only one", "Take {only }one"],
  ] as const)(
    "never cuts a number, or a word that changed: %s",
    async (_, was, edit, now, says) => {
      const [start, end, text] = edit;
      const write = (ben: TestPage) =>
        end > start ? void ben.replace(0, start, end, text) : press(text, 0, start)(ben);
      const all = await beside(write, [was, "End"]);
      expect(all.ben.drafts).toEqual([now]);
      await rest(all);
      all.pauses();
      await rest(all, 0);
      expect(inFile(all.server)).toEqual([says, "End"]);
    },
  );
  it("is not decided with the others before they saw it as a suggestion", async () => {
    const start = desk(["Dose 10 mg", "Take 5"]);
    start.does(() => start.ada.propose(1, 5, 6, "6", "ada"));
    const all = busy(start);
    all.ben.pull();
    dose()(all.ben);
    await rest(all, HOLD_MS + 10);
    await rest(all);
    all.pauses();
    await vi.advanceTimersByTimeAsync(0);
    expect(all.ben.marked).toEqual(["Dose [10]{20} mg", "Take [5]{6}"]);
    all.ben.editor.exec({ type: "rejectAllRevisions" });
    await rest(all, 50);
    expect(inFile(all.server)).toEqual(["Dose [10]{20} mg", "Take 5"]);
    all.ben.editor.exec({ type: "rejectAllRevisions" });
    await rest(all, 50);
    expect(inFile(all.server)).toEqual(["Dose 10 mg", "Take 5"]);
  });
  it("leaves the cursor behind it, to write on", async () => {
    const all = await beside(press("now ", 0, 5));
    all.pauses();
    await rest(all);
    expect(all.ben.caret).toEqual({ at: 0, offset: 9 });
  });
  it("goes on in the same draft after a pause, and in one of its own elsewhere", async () => {
    const all = await beside(press("no", 0, 5));
    const { ben, server, pauses } = all;
    await rest(all);
    for (const key of "w ") ben.press(key);
    await rest(all, HOLD_MS + 10);
    expect(waiting(ben)).toEqual([["Dose now 10 mg", true]]);
    ben.click(0, 10);
    await vi.advanceTimersByTimeAsync(0);
    ben.press("!");
    await rest(all, HOLD_MS + 10);
    expect(ben.drafts).toEqual(["Dose now 10 mg", "Dose 10 mg!"]);
    await rest(all);
    pauses();
    await rest(all, 0);
    expect([ben.drafts, inFile(server)]).toEqual([[], ["Dose {now }10 mg{!}", "End"]]);
    // They were made in one step, and go in one.
    ben.session.undo();
    ben.go();
    expect(inFile(server)).toEqual(LINES);
  });
  it("goes in when the window that has the turn hangs", async () => {
    const all = desk(LINES);
    all.does(() => {});
    all.ada.hear = () => {};
    press("now ", 0, 5)(all.ben);
    await rest(all, HOLD_MS + 10);
    expect(waiting(all.ben)).toEqual([["Dose now 10 mg", true]]);
    await rest(all, PAUSE_MS);
    await rest(all, ANSWER_MS);
    expect([all.ben.drafts, inFile(all.server)]).toEqual([[], ["Dose {now }10 mg", "End"]]);
  });
});

describe("their own replacement stays one", () => {
  /** Ben suggested 20 for 10, and Ada writes elsewhere. */
  const suggested = async (write: (ben: TestPage) => void) => {
    const start = desk(LINES);
    start.does(() => start.ada.propose(0, 5, 7, "20", "ben"));
    start.ben.pull();
    expect(start.ben.marked[0]).toBe("Dose [10]{20} mg");
    const all = busy(start);
    write(all.ben);
    await rest(all, HOLD_MS + 10);
    await rest(all);
    return all;
  };
  it.each([
    ["its last digit", (ben: TestPage) => ben.replace(0, 8, 9, "5"), "25"],
    ["all of it", (ben: TestPage) => ben.replace(0, 7, 9, "35"), "35"],
    ["a digit more", (ben: TestPage) => press("0", 0, 9)(ben), "200"],
    ["a digit before", (ben: TestPage) => press("1", 0, 7)(ben), "120"],
  ] as const)("when they change %s while they wait", async (_, write, now) => {
    const all = await suggested(write);
    expect(waiting(all.ben)).toEqual([[`Dose ${now} mg`, true]]);
    all.pauses();
    await rest(all, 0);
    // It was written in pieces, at other times.
    const file = inFile(all.server).map((line) => line.replaceAll("}{", ""));
    expect([all.ben.drafts, file]).toEqual([[], [`Dose [10]{${now}} mg`, "End"]]);
    const paragraph = elements(all.server.pkg, "p")[0]!;
    expect(suggestionsIn(paragraph)).toHaveLength(1);
    // Now it is painted, too.
    await rest(all, 50);
    const [item] = all.ben.editor.getReviewItems!() as unknown as ReadonlyArray<{ key: string }>;
    all.ben.editor.rejectReviewItem(item!.key);
    all.ben.go();
    expect(inFile(all.server)).toEqual(LINES);
  });
  it.each(["accept", "reject"] as const)("and is no change once someone said %s", async (way) => {
    const all = await suggested((ben) => ben.replace(0, 8, 9, "5"));
    const { ada, ben, server, pauses } = all;
    ada.op({ op: way === "accept" ? "acceptAllRevisions" : "rejectAllRevisions" } as never);
    ada.push();
    pauses();
    await rest(all);
    const says = way === "accept" ? "Dose 20 mg" : "Dose 10 mg";
    expect([waiting(ben), inFile(server)]).toEqual([[["Dose 25 mg", false]], [says, "End"]]);
  });
});

/** Ben writes these one after the other, somewhere else in between, each over what was there. */
async function writesAll(
  text: string,
  edits: ReadonlyArray<readonly [string, string]>,
  raised?: readonly [start: number, end: number],
) {
  const start = desk([text, "End"]);
  if (raised !== undefined) {
    const properties = [{ localName: "vertAlign", attributes: { val: "superscript" } }];
    const [paragraphId, [from, end]] = [start.ada.place(0), raised];
    start.does(() =>
      start.ada.op({ op: "setRunProperties", paragraphId, start: from, end, properties } as never),
    );
    start.ben.pull();
  }
  const all = busy(start);
  for (const [from, to] of edits) {
    // `10|` is the place behind it.
    const [word, isBehind] = [from.replace("|", ""), from.endsWith("|")];
    const start = text.lastIndexOf(word) + (isBehind ? word.length : 0);
    if (isBehind) press(to, 0, start)(all.ben);
    else all.ben.replace(0, start, start + word.length, to);
    await rest(all, HOLD_MS + 10);
    all.ben.click(1, 0);
  }
  const drafts = all.ben.drafts;
  expect([drafts.length, inFile(all.server)]).toEqual([edits.length, [text, "End"]]);
  all.pauses();
  await rest(all);
  await rest(all, 60);
  return { ...all, drafts };
}

describe("drafts about one value all stay, and the paragraph as it was", () => {
  it.each([
    ["the number and its unit", "Dose 10 mg", ["10", "20"], ["mg", "g"]],
    ["both parts of an e-number", "Mass 1.2e-3 g", ["1", "2"], ["3", "4"]],
    ["a power of ten", "Mass 1 × 10^-3 g", ["1 ", "2 "], ["3", "4"]],
    ["a power with small digits", "Mass 1 × 10⁻³ g", ["1 ", "2 "], ["³", "⁴"]],
    ["a power alone", "Mass 10^-3 g", ["10", "20"], ["3", "4"]],
    ["a small power alone", "Mass 10⁻³ g", ["10", "20"], ["³", "⁴"]],
    ["digits in groups", "In 10 000 cases", ["10", "25"], ["000", "500"]],
    ["both ends of a range", "Dose 10–30 mg", ["10", "20"], ["30", "40"]],
    ["a range in words", "Dose 10 to 30 mg", ["10", "20"], ["30", "40"]],
    ["the two of a plus-minus", "Mean 5 ± 2 s", ["5", "6"], ["2", "3"]],
    ["a comparison and its number", "Here p < 0.05 now", ["<", ">"], ["0.05", "0.01"]],
    ["the unit and its divisor", "Dose 10 mg/kg", ["mg", "g"], ["kg", "day"]],
    ["the number and its divisor", "Dose 10 mg/kg", ["10", "20"], ["/kg", ""]],
    ["what comes behind the unit", "Dose 10 mg now", ["10", "20"], ["mg|", "/kg"]],
    ["what makes it a range", "Dose 10 mg now", ["10|", " to 30"], ["mg", "g"]],
    ["a sign that comes", "Shift 10 mm", ["Shift |", "<"], ["10", "20"]],
    ["in Hebrew", "מינון 10 מ״ג ביום", ["10", "20"], ["מ״ג", "גרם"]],
    ["digits of Arabic", "الجرعة ١٠–٣٠ مل", ["١٠", "٢٠"], ["٣٠", "٤٠"]],
  ] as const)("%s", async (_, text, one, other) => {
    const { ben, drafts, server } = await writesAll(text, [one, other]);
    expect(waiting(ben)).toEqual(drafts.map((draft) => [draft, false]));
    expect(inFile(server)).toEqual([text, "End"]);
  });
  it("also when the exponent is raised", async () => {
    const text = "Mass 1 × 10-3 g";
    const edits = [
      ["1 ", "2 "],
      ["3", "4"],
    ] as const;
    const { ben, drafts, server } = await writesAll(text, edits, [11, 13]);
    expect(waiting(ben)).toEqual(drafts.map((draft) => [draft, false]));
    expect(inFile(server)).toEqual([text, "End"]);
  });
  it("with a third one that is about something else", async () => {
    const text = "Dose 10 mg twice";
    const all = await writesAll(text, [
      ["10", "20"],
      ["mg", "g"],
      ["twice", "daily"],
    ]);
    expect([waiting(all.ben).length, inFile(all.server)]).toEqual([3, [text, "End"]]);
  });
  it.each([
    ["two numbers", "Give 10 and 30", ["10", "20"], ["30", "40"], "Give [10]{20} and [30]{40}"],
    ["two doses", "10 mg, 30 mg", ["10", "20"], ["30", "40"], "[10]{20} mg, [30]{40} mg"],
    [
      "a word behind",
      "Dose 10 mg now",
      ["10", "20"],
      ["now", "later"],
      "Dose [10]{20} mg [now]{later}",
    ],
    [
      "a word that comes",
      "Dose 10 mg",
      ["10", "20"],
      ["mg|", " daily"],
      "Dose [10]{20} mg{ daily}",
    ],
    [
      "two years",
      "In 2019 and 2020",
      ["2019", "2018"],
      ["2020", "2021"],
      "In [2019]{2018} and [2020]{2021}",
    ],
  ] as const)("but not %s", async (_, text, one, other, says) => {
    const { ben, server } = await writesAll(text, [one, other]);
    expect([ben.drafts, inFile(server)]).toEqual([[], [says, "End"]]);
  });
});

describe("one changed piece goes in whole, and yes and no give each side", () => {
  const CASES = [
    ["a last digit of an exponent", "Mass 1.2e-3 g", "3", "4", "Mass [1.2e-3]{1.2e-4} g"],
    ["a number before its exponent", "Mass 1.2e-3 g", "1", "2", "Mass [1.2e-3]{2.2e-3} g"],
    ["a sign of an exponent", "Mass 1.2e-3 g", "-", "+", "Mass [1.2e-3]{1.2e+3} g"],
    ["a power of ten", "Mass 1 × 10^-3 g", "3", "4", "Mass [1 × 10^-3]{1 × 10^-4} g"],
    ["a small power", "Mass 10⁻³ g", "³", "⁴", "Mass [10⁻³]{10⁻⁴} g"],
    ["digits in groups", "In 10 000 cases", "10", "25", "In [10 000]{25 000} cases"],
    ["a number and not its unit", "Dose 10 mg", "0", "5", "Dose [10]{15} mg"],
    ["a unit and not its number", "Dose 10 mg", "mg", "g", "Dose 10 [mg]{g}"],
    ["one end of a range", "Dose 10–30 mg", "30", "40", "Dose 10–[30]{40} mg"],
    ["a number and not its comparison", "Here p < 0.05", "5", "1", "Here p < [0.05]{0.01}"],
    ["a sign", "Shift −5 °C", "−", "+", "Shift [−5]{+5} °C"],
    ["a decimal comma", "Mass 0,023 g", "023", "034", "Mass [0,023]{0,034} g"],
    ["a number behind a full stop", "As (said).12 Then", "2", "3", "As (said).[12]{13} Then"],
    ["Arabic digits", "الجرعة ١٠ مل", "١٠", "٢٠", "الجرعة [١٠]{٢٠} مل"],
    ["Hebrew", "מינון 10 מ״ג", "10", "25", "מינון [10]{25} מ״ג"],
    ["letters that begin alike", "Term 𝛁 today", "𝛁", "𝛛", "Term [𝛁]{𝛛} today"],
    ["faces that begin alike", "Result 😀", "😀", "😁", "Result [😀]{😁}"],
    ["one of three faces", "Is 😁😀😁 now", "😀", "😂", "Is 😁[😀]{😂}😁 now"],
    ["faces that end alike", "Is 😀 now", "😀", "🨀", "Is [😀]{🨀} now"],
    ["a flag", "In 🇮🇱 now", "🇱", "🇹", "In [🇮🇱]{🇮🇹} now"],
    [
      "a letter with its accent",
      "Take cafe\u0301 now",
      "e\u0301",
      "é",
      "Take [cafe\u0301]{café} now",
    ],
  ] as const;
  it.each(CASES)("%s", async (_, text, from, to, says) => {
    const all = await writesAll(text, [[from, to]]);
    const { ben, server, drafts } = all;
    expect([ben.drafts, inFile(server)]).toEqual([[], [says, "End"]]);
    ben.session.undo();
    ben.go();
    expect([ben.drafts, inFile(server)]).toEqual([[], [text, "End"]]);
    ben.session.redo();
    ben.go();
    await rest(all, 60);
    expect(inFile(server)).toEqual([says, "End"]);
    ben.editor.exec({ type: "acceptAllRevisions" });
    await rest(all, 60);
    server.restart();
    expect(inFile(server)).toEqual([drafts[0], "End"]);
  });
  it.each([
    [["3", "4"], "Mass 1 × 10-[3]{4} g"],
    [["1 ", "2 "], "Mass [1]{2} × 10-3 g"],
  ] as const)("a raised exponent keeps its look: %s", async (edit, says) => {
    const text = "Mass 1 × 10-3 g";
    const all = await writesAll(text, [edit], [11, 13]);
    expect([all.ben.drafts, inFile(all.server)]).toEqual([[], [says, "End"]]);
    all.ben.editor.exec({ type: "acceptAllRevisions" });
    await rest(all, 60);
    expect(inFile(all.server)).toEqual([all.drafts[0], "End"]);
    const raised = elements(all.server.pkg, "r").filter((run) =>
      run.children.some(
        (each) =>
          "localName" in each &&
          each.localName === "rPr" &&
          JSON.stringify(each).includes("superscript"),
      ),
    );
    expect(raised.map((run) => wordsIn(run)).join("")).toBe(edit[0] === "3" ? "-4" : "-3");
  });
  it.each(CASES)("%s, and no", async (_, text, from, to) => {
    const all = await writesAll(text, [[from, to]]);
    all.ben.editor.exec({ type: "rejectAllRevisions" });
    await rest(all, 60);
    expect(inFile(all.server)).toEqual([text, "End"]);
  });
});

describe("it stays beside, with both there to see", () => {
  const stays = async (all: Awaited<ReturnType<typeof beside>>, text: string) => {
    const before = inFile(all.server);
    await rest(all);
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest(all);
    expect([waiting(all.ben), inFile(all.server)]).toEqual([[[text, false]], before]);
  };
  it("when someone changed the paragraph", async () => {
    const all = await beside(dose());
    all.ada.replace(0, 5, 7, "30");
    all.ada.push();
    await stays(all, "Dose 20 mg");
  });
  it("when the paragraph is gone", async () => {
    const all = await beside(dose());
    all.ada.op({ op: "deleteBlock", blockId: all.ada.place(0) });
    all.ada.push();
    await stays(all, "Dose 20 mg");
  });
  it("when it is about someone else's suggestion", async () => {
    const start = desk(LINES);
    start.does(() => start.ada.propose(0, 5, 7, "20", "ada"));
    start.ben.pull();
    const all = busy(start);
    all.ben.replace(0, 8, 9, "5");
    await rest(all, HOLD_MS + 10);
    await stays(all, "Dose 25 mg");
  });
  const BODY = { kind: "body" } as const;
  it("when they made a new paragraph", async () => {
    const all = await beside((ben) => {
      const paragraphId = ben.engine.place(0);
      const { session } = ben;
      session.gateOperations([{ op: "insertText", paragraphId, offset: 4, text: "s" }], BODY);
      session.gateOperations([{ op: "splitParagraph", paragraphId, offset: 4 }], BODY);
    });
    const before = inFile(all.server);
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest(all);
    expect([waiting(all.ben), inFile(all.server)]).toEqual([
      [
        ["Doses", false],
        [" 10 mg", false],
      ],
      before,
    ]);
  });
  it("when they wrote in a look of its own", async () => {
    const all = await beside((ben) => {
      const paragraphId = ben.engine.place(0);
      const bold = [{ localName: "b" }];
      ben.session.gateOperations(
        [
          { op: "insertText", paragraphId, offset: 0, text: "New " },
          { op: "setRunProperties", paragraphId, start: 0, end: 4, properties: bold },
        ] as never,
        BODY,
      );
    });
    await stays(all, "New Dose 10 mg");
  });
  it("when someone changed how the paragraph looks", async () => {
    const all = await beside(dose());
    const paragraphId = all.ada.place(0);
    const bold = [{ localName: "b" }];
    all.ada.op({
      op: "setRunProperties",
      paragraphId,
      start: 0,
      end: 4,
      properties: bold,
    } as never);
    all.ada.push();
    await stays(all, "Dose 20 mg");
  });
  it("when two drafts are about the same words", async () => {
    const all = await beside(dose());
    await rest(all);
    all.ben.click(1, 0);
    dose("30")(all.ben);
    await rest(all);
    const before = inFile(all.server);
    all.pauses();
    await rest(all);
    expect(waiting(all.ben)).toEqual([
      ["Dose 20 mg", false],
      ["Dose 30 mg", false],
    ]);
    expect(inFile(all.server)).toEqual(before);
  });
});

it("is a suggestion in a cell, unless someone suggested to take its row away", async () => {
  for (const isGone of [false, true]) {
    const start = desk(LINES);
    start.does(() => start.ada.table(1));
    start.does(() => start.ada.type(1, "10 mg"));
    start.ben.pull();
    const all = busy(start);
    const { ada, ben, server } = all;
    ben.replace(1, 0, 2, "20");
    await rest(all, HOLD_MS + 10);
    expect(waiting(ben)).toEqual([["20 mg", true]]);
    if (isGone) {
      const [tableId, rowId] = ["tbl", "tr"].map((name) => elements(ada.pkg, name)[0]!.id);
      const revision = { ...REVISION, author: "ada" };
      expect(ada.op({ op: "deleteTableRow", tableId, rowId, revision } as never)).toBe(true);
    } else ada.type(2, "in the next cell");
    ada.push();
    await rest(all);
    all.pauses();
    await rest(all);
    const says = inFile(server)[1];
    expect([waiting(ben), says]).toEqual(
      isGone ? [[["20 mg", false]], "10 mg"] : [[], "[10]{20} mg"],
    );
  }
});

describe("nothing goes in twice, or after they took it away", () => {
  it("not after undo", async () => {
    const all = await beside(dose());
    const { ben, server, pauses } = all;
    pauses();
    await rest(all);
    ben.session.undo();
    ben.go();
    for (let i = 0; i < 3; i += 1) await rest(all);
    expect([ben.drafts, inFile(server)]).toEqual([[], LINES]);
    ben.session.redo();
    ben.go();
    expect(inFile(server)).toEqual(["Dose [10]{20} mg", "End"]);
  });
  it("not after they discarded it", async () => {
    const all = await beside(dose());
    all.ben.session.discard(all.ben.session.window!.drafts[0]!);
    all.pauses();
    await rest(all);
    expect([all.ben.drafts, inFile(all.server)]).toEqual([[], LINES]);
  });
  it("only stands beside in the next window, whatever happens there", async () => {
    const all = await beside(dose());
    const left = all.ben.close();
    expect(JSON.stringify(left)).not.toContain("waits");
    all.pauses();
    const next = new TestPage(all.server, "ben", [left]);
    for (let i = 0; i < 3; i += 1) await rest({ ...all, ben: next });
    press("!", 1, 3)(next);
    await rest({ ...all, ben: next });
    expect([waiting(next), inFile(all.server)]).toEqual([
      [["Dose 20 mg", false]],
      ["Dose 10 mg", "End!"],
    ]);
  });
  it.each([false, true])(
    "goes on waiting while the line is broken; changed: %s",
    async (isOther) => {
      const all = await beside(dose());
      const { ben, server, ada, pauses, wait } = all;
      ben.cut();
      wait(5000);
      if (isOther) ada.type(0, "X");
      ada.push();
      ben.back();
      pauses();
      await rest(all);
      expect([ben.drafts, inFile(server)[0]]).toEqual(
        isOther ? [["Dose 20 mg"], "XDose 10 mg"] : [[], "Dose [10]{20} mg"],
      );
    },
  );
  /** The suggestion is made, and the line breaks before anyone hears of it. */
  const broken = async (isIn: boolean) => {
    const all = await beside(dose());
    await rest(all);
    const { ben, pauses } = all;
    const { deliver } = ben;
    ben.deliver = () => {};
    pauses();
    await vi.advanceTimersByTimeAsync(0);
    expect([ben.drafts, ben.sent.length]).toEqual([[], 1]);
    if (isIn) deliver.call(ben);
    ben.deliver = deliver;
    return all;
  };
  it.each([false, true])("goes in once if the line broke meanwhile; arrived: %s", async (isIn) => {
    const all = await broken(isIn);
    all.ben.cut();
    all.wait(500);
    all.ben.back();
    await rest(all);
    expect([all.ben.drafts, inFile(all.server)]).toEqual([[], ["Dose [10]{20} mg", "End"]]);
    expect(all.server.taken).toHaveLength(1);
  });
  it("is a draft again if someone else came first", async () => {
    const all = await broken(false);
    const { ben, ada, server, wait } = all;
    ben.cut();
    wait(5000);
    ada.replace(0, 5, 7, "30");
    ada.push();
    ben.back();
    for (let i = 0; i < 3; i += 1) await rest(all);
    expect([waiting(ben), inFile(server)]).toEqual([
      [["Dose 20 mg", false]],
      ["Dose 30 mg", "End"],
    ]);
  });
  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    "is with the next window if this one closed; arrived: %s, changed: %s",
    async (isIn, isOther) => {
      const all = await broken(isIn);
      const { ben, ada, server, wait } = all;
      const left: WordLeft = ben.close();
      wait(5000);
      if (isOther) {
        ada.type(0, "X");
        ada.push();
      }
      const next = new TestPage(server, "ben", [left]);
      for (let i = 0; i < 3; i += 1) await rest({ ...all, ben: next });
      const x = isOther ? "X" : "";
      const isThere = isIn || !isOther;
      expect([waiting(next), inFile(server)[0]]).toEqual([
        isThere ? [] : [["Dose 20 mg", false]],
        isThere ? `${x}Dose [10]{20} mg` : "XDose 10 mg",
      ]);
    },
  );
  it("starts from the file as anyone else reads it", async () => {
    const all = await beside(dose());
    all.pauses();
    await rest(all);
    const other = new TestWindow(all.server, "eve");
    expect(marked(other.pkg)).toEqual(["Dose [10]{20} mg", "End"]);
  });
});

describe("keys that waited go in only where the person saw them go", () => {
  type All = ReturnType<typeof busy>;
  /** Ben presses these, Ada does something, and then the turn is his: at once, or after a while. */
  const held = async (
    how: "at once" | "with her change" | "later",
    write: (ben: TestPage) => void,
    change: (all: All) => unknown,
    lines: ReadonlyArray<string> = LINES,
  ) => {
    const all = busy(desk(lines));
    write(all.ben);
    expect(all.ben.drafts).toEqual([]);
    change(all);
    all.ada.push();
    if (how !== "with her change") all.ben.pull();
    if (how === "later") await rest(all, HOLD_MS + 10);
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest(all);
    all.server.restart();
    return { ...all, says: [inFile(all.server), waiting(all.ben)] };
  };
  const WAYS = ["at once", "with her change", "later"] as const;
  const to30 = ({ ada }: All) => ada.replace(0, 5, 7, "30");
  const over =
    (text: string, start = 5, end = 7) =>
    (ben: TestPage) => {
      ben.select(0, start, end);
      for (const key of text) ben.press(key);
    };
  const keys =
    (offset: number, ...all: ReadonlyArray<string>) =>
    (ben: TestPage) => {
      ben.click(0, offset);
      for (const key of all) ben.press(key);
    };
  const KEYS = [
    ["one digit", keys(6, "9"), "Dose 190 mg"],
    ["several", keys(6, "9", "5"), "Dose 1950 mg"],
    ["one taken back", keys(7, "5", "Backspace", "7"), "Dose 107 mg"],
    ["only a deletion", keys(7, "Backspace"), "Dose 1 mg"],
    ["over a selection", over("25"), "Dose 25 mg"],
    ["over a selection from behind", over("25", 7, 5), "Dose 25 mg"],
    [
      "a selection that goes",
      (ben: TestPage) => (ben.select(0, 5, 8), ben.press("Backspace")),
      "Dose mg",
    ],
    [
      "a selection from behind that goes",
      (ben: TestPage) => (ben.select(0, 8, 5), ben.press("Backspace")),
      "Dose mg",
    ],
  ] as const;
  it.each(WAYS.flatMap((way) => KEYS.map((each) => [way, ...each] as const)))(
    "%s: %s, and her number stays",
    async (way, _, write, now) => {
      const { says } = await held(way, write, to30);
      expect(says).toEqual([["Dose 30 mg", "End"], [[now, false]]]);
    },
  );
  const ENDS = [
    ["from the front", 5, 7],
    ["from behind", 7, 5],
  ] as const;
  it.each(WAYS.flatMap((way) => ENDS.map((each) => [way, ...each] as const)))(
    "%s: all that is selected %s goes, when she wrote in another paragraph",
    async (way, _, start, end) => {
      const isLate = way === "later";
      const elsewhere = ({ ada }: All) => ada.type(1, "The ");
      const typed = await held(way, over("25", start, end), elsewhere);
      expect(typed.says).toEqual([[isLate ? "Dose [10]{25} mg" : "Dose 25 mg", "The End"], []]);
      const erased = await held(
        way,
        (ben) => (ben.select(0, start, end), ben.press("Backspace")),
        elsewhere,
      );
      expect(erased.says).toEqual([[isLate ? "Dose [10] mg" : "Dose  mg", "The End"], []]);
    },
  );
  it.each(WAYS)("%s: she wrote in another paragraph, or changed only a look", async (way) => {
    const says = way === "later" ? "Dose [10]{190} mg" : "Dose 190 mg";
    const other = await held(way, keys(6, "9"), ({ ada }) => ada.type(1, "The "));
    expect(other.says).toEqual([[says, "The End"], []]);
    const look = await held(way, keys(6, "9"), ({ ada }) =>
      ada.op({
        op: "setRunProperties",
        paragraphId: ada.place(0),
        start: 0,
        end: 4,
        properties: [{ localName: "b" }],
      } as never),
    );
    // As a suggestion it could not say what no gives back.
    expect(look.says).toEqual(
      way === "later" ? [LINES, [["Dose 190 mg", false]]] : [["Dose 190 mg", "End"], []],
    );
  });
  it.each(WAYS)("%s: the paragraph is gone, and nothing goes in elsewhere", async (way) => {
    const { says } = await held(way, keys(6, "9", "5"), ({ ada }) =>
      ada.op({ op: "deleteBlock", blockId: ada.place(0) }),
    );
    expect(says).toEqual([["End"], [["Dose 1950 mg", false]]]);
  });
  it.each(WAYS)("%s: after a pause in the same draft", async (way) => {
    const all = await beside(press("no", 0, 5));
    await rest(all);
    all.ben.press("w");
    to30(all);
    all.ada.push();
    if (way !== "with her change") all.ben.pull();
    if (way === "later") await rest(all, HOLD_MS + 10);
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest(all);
    expect([waiting(all.ben), inFile(all.server)[0]]).toEqual([
      [["Dose now10 mg", false]],
      "Dose 30 mg",
    ]);
  });
  it("and what they type on goes to the same draft, though the turn is theirs", async () => {
    const all = busy(desk(LINES));
    keys(6, "9")(all.ben);
    to30(all);
    all.ada.push();
    all.pauses();
    await rest(all, 0);
    expect(all.ben.session.turn.isMine).toBe(true);
    all.ben.press("5");
    expect(waiting(all.ben)).toEqual([["Dose 1950 mg", false]]);
    all.ben.click(1, 0);
    all.ben.press("T");
    await rest(all);
    expect([waiting(all.ben), inFile(all.server)]).toEqual([
      [["Dose 1950 mg", false]],
      ["Dose 30 mg", "TEnd"],
    ]);
  });
  it("not split when she changed it and changed it back", async () => {
    const { says } = await held("at once", keys(6, "9", "5"), (all) => {
      to30(all);
      all.ada.push();
      all.ben.pull();
      all.ada.replace(0, 5, 7, "10");
    });
    expect(says).toEqual([["Dose 1950 mg", "End"], []]);
  });
  const SPREADS = [
    ["down", [0, 7], [1, 4]],
    ["up", [1, 4], [0, 7]],
  ] as const;
  const across =
    ([, from, to]: (typeof SPREADS)[number], text: string) =>
    (ben: TestPage) => {
      ben.selectOver({ at: from[0], offset: from[1] }, { at: to[0], offset: to[1] });
      for (const key of text) ben.press(key);
    };
  const DOSES = ["Dose 10 mg", "Take 20 ml", "End"];
  it.each(WAYS.flatMap((way) => SPREADS.map((each) => [way, each] as const)))(
    "%s: over two paragraphs, %s",
    async (way, spread) => {
      const elsewhere = await held(
        way,
        across(spread, "25"),
        ({ ada }) => ada.type(2, "The "),
        DOSES,
      );
      expect(elsewhere.says).toEqual(
        way === "later"
          ? [["Dose 10 mg", "Take 20 ml", "The End"], [["Dose 1025 20 ml", false]]]
          : [["Dose 1025 20 ml", "The End"], []],
      );
      const second = await held(
        way,
        across(spread, "25"),
        ({ ada }) => ada.replace(1, 5, 7, "30"),
        DOSES,
      );
      expect(second.says).toEqual([["Dose 10 mg", "Take 30 ml", "End"], [["Dose 1025", false]]]);
    },
  );
  it.each(WAYS)("%s: over two cells they are one replacement in the first", async (way) => {
    const cells = async (change: (all: All) => unknown) => {
      const start = desk(LINES);
      start.does(() => start.ada.table(1));
      start.does(() => start.ada.type(1, "67"));
      start.does(() => start.ada.type(2, "Scale"));
      start.ben.pull();
      const all = busy(start);
      all.ben.selectOver({ at: 1, offset: 0 }, { at: 2, offset: 5 }, "cells");
      for (const key of "25") all.ben.press(key);
      change(all);
      all.ada.push();
      if (way !== "with her change") all.ben.pull();
      if (way === "later") await rest(all, HOLD_MS + 10);
      all.pauses();
      for (let i = 0; i < 3; i += 1) await rest(all);
      return [inFile(all.server).slice(1, 3), waiting(all.ben)];
    };
    expect(await cells(({ ada }) => ada.type(0, "The "))).toEqual([
      [way === "later" ? "[67]{25}" : "25", "Scale"],
      [],
    ]);
    expect(await cells(({ ada }) => ada.replace(1, 0, 2, "70"))).toEqual([
      ["70", "Scale"],
      [["25", false]],
    ]);
  });
  it("nor does a command about what was selected there", async () => {
    const all = busy(desk(LINES));
    all.ben.select(0, 5, 7);
    all.ben.editor.exec({ type: "addComment", text: "why 10?" } as { type: string });
    to30(all);
    all.ada.push();
    all.pauses();
    await rest(all);
    expect([all.ben.drafts, inFile(all.server)]).toEqual([["why 10?"], ["Dose 30 mg", "End"]]);
    expect(all.ben.told.map(({ isStale }) => isStale)).toEqual([true]);
  });
  it("wherever the page says that they are", async () => {
    const all = await beside((ben) => {
      ben.click(1, 0);
      dose()(ben);
    });
    to30(all);
    all.ada.push();
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest(all);
    expect([waiting(all.ben), inFile(all.server)]).toEqual([
      [["Dose 20 mg", false]],
      ["Dose 30 mg", "End"],
    ]);
  });
});

describe("the cursor is where they stopped, once it is a suggestion", () => {
  it.each([
    ["in the middle of a number", [6, "9"], "7", "Dose 1970 mg"],
    ["at its end", [7, "0"], "5", "Dose 1005 mg"],
    ["before it", [5, "2"], "7", "Dose 2710 mg"],
  ] as const)("%s", async (_, [offset, key], next, says) => {
    const all = await beside(press(key, 0, offset));
    all.pauses();
    await rest(all);
    all.ben.press(next);
    all.ben.go();
    expect(inFile(all.server)[0]!.replaceAll(/\[[^\]]*\]|[{}]/gu, "")).toBe(says);
  });
  it.each([
    ["in front of the number", 5, "5", "Backspace", "Dose 710 mg"],
    ["in the number", 6, "4", "Backspace", "Dose 170 mg"],
    ["behind it", 7, "Backspace", "Backspace", "Dose 7 mg"],
  ] as const)(
    "and also after they take a letter of it back: %s",
    async (_, offset, one, two, says) => {
      const all = busy(desk(LINES));
      all.ben.click(0, offset);
      all.ben.press(one);
      await rest(all, HOLD_MS + 10);
      all.pauses();
      for (let i = 0; i < 2; i += 1) await rest(all);
      expect(inFile(all.server)[0]).toMatch(/\[10\]/u);
      all.ben.press(two);
      await rest(all, 100);
      all.ben.press("7");
      await rest(all);
      expect([inFile(all.server)[0], all.ben.drafts]).toEqual([says, []]);
    },
  );
  it("with another one of theirs before it", async () => {
    const all = await beside(dose("2000"));
    all.ben.click(0, 10);
    await vi.advanceTimersByTimeAsync(0);
    press(" no", 0, 10)(all.ben);
    await rest(all, HOLD_MS + 10);
    all.pauses();
    await rest(all);
    expect(inFile(all.server)[0]).toBe("Dose [10]{2000} mg{ no}");
    all.ben.press("w");
    all.ben.go();
    expect(inFile(all.server)[0]).toMatch(/^Dose \[10\]\{2000\} mg.*no\}?w$/u);
  });
});

describe("they discard a draft, and all of it is gone", () => {
  const isGone = async (all: Awaited<ReturnType<typeof beside>>) => {
    expect(all.ben.drafts).toEqual([]);
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest(all);
    expect([all.ben.drafts, inFile(all.server)]).toEqual([[], LINES]);
  };
  const discard = ({ session }: TestPage, shown = session.window!.drafts[0]!) =>
    session.discard(shown);
  it.each([false, true])(
    "with a letter the editor still has; asked before: %s",
    async (isAsked) => {
      const all = await beside(press("no", 0, 5));
      const shown = all.ben.session.window!.drafts[0]!;
      all.ben.typeSoon("w");
      if (isAsked) all.ben.editor.can({ type: "toggleBold" });
      discard(all.ben, shown);
      await isGone(all);
    },
  );
  it("with a key that waits", async () => {
    const all = await beside(press("no", 0, 5));
    await rest(all);
    all.ben.press("w");
    expect(all.ben.drafts).toEqual(["Dose no10 mg"]);
    discard(all.ben);
    await isGone(all);
  });
  it("but not another one", async () => {
    const all = await beside(press("no ", 0, 5));
    all.ben.click(1, 0);
    press("The ", 1, 0)(all.ben);
    await rest(all, HOLD_MS + 10);
    discard(all.ben);
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest(all);
    expect([all.ben.drafts, inFile(all.server)]).toEqual([[], ["Dose 10 mg", "{The }End"]]);
  });
});

describe("a draft goes on until they go elsewhere", () => {
  type All = ReturnType<typeof busy>;
  const to30 = ({ ada, ben }: All) => {
    ada.replace(0, 5, 7, "30");
    ada.push();
    ben.pull();
  };
  /** How Ben gets a draft that says 2 for his 10, and what the document and it say then. */
  const PRIVATE = [
    ["she changed the number", 5, to30, ["Dose 30 mg", "End"], "Dose 2 mg"],
    ["she changed it before a pause", 5, null, ["Dose 30 mg", "End"], "Dose 2 mg"],
    ["it is over two paragraphs", -1, () => {}, LINES, "Dose 2d"],
    [
      "the paragraph is gone",
      5,
      ({ ada, ben }: All) => {
        ada.op({ op: "deleteBlock", blockId: ada.place(0) });
        ada.push();
        ben.pull();
        // The editor puts the cursor somewhere.
        ben.click(0, 0);
      },
      ["End"],
      "Dose 2 mg",
    ],
  ] as const;
  type Case = (typeof PRIVATE)[number];
  const at2 = async ([, start, change]: Case, ms: number) => {
    const all = busy(desk(LINES));
    if (start < 0) all.ben.selectOver({ at: 0, offset: 5 }, { at: 1, offset: 2 });
    else all.ben.select(0, start, 7);
    all.ben.press("2");
    if (change === null) {
      await rest(all, HOLD_MS + 10);
      to30(all);
    } else change(all);
    await rest(all, ms);
    return all;
  };
  const settle = async (all: All, ben = all.ben) => {
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest({ ...all, ben });
    const file = inFile(all.server);
    all.server.restart();
    expect(inFile(all.server)).toEqual(file);
    return [file, waiting(ben)];
  };
  const PAUSES = [PAUSE_MS - 1, PAUSE_MS, 60_000];
  const CASES = PRIVATE.flatMap((each) => PAUSES.map((ms) => [each[0], ms, each] as const));
  it.each(CASES)("%s, after %i ms", async (_, ms, each) => {
    const [file, was] = [each[3], each[4]];
    const now = [[was.replace("2", "25"), false]];
    const first = await at2(each, ms);
    first.ben.press("5");
    expect(await settle(first)).toEqual([file, now]);
    const busyStill = await at2(each, ms);
    busyStill.ben.press("5");
    await rest(busyStill, 0);
    await rest(busyStill, HOLD_MS + 10);
    expect(busyStill.ben.drafts).toEqual([now[0]![0]]);
    expect(await settle(busyStill)).toEqual([file, now]);
    const free = await at2(each, ms);
    free.pauses();
    for (let i = 0; i < 3; i += 1) await rest(free);
    free.ben.press("5");
    expect(await settle(free)).toEqual([file, now]);
    const closed = await at2(each, ms);
    closed.ben.press("5");
    const next = new TestPage(closed.server, "ben", [closed.ben.close()]);
    expect(await settle(closed, next)).toEqual([file, now]);
    const gone = await at2(each, ms);
    const shown = gone.ben.session.window!.drafts[0]!;
    gone.ben.press("5");
    gone.ben.session.discard(shown);
    expect(await settle(gone)).toEqual([file, []]);
  });
  const MOVES = [
    ["elsewhere", (ben: TestPage) => ben.click(1, 3), ["Dose 30 mg", "End5"]],
    ["a letter on", (ben: TestPage) => ben.click(0, 0), ["5Dose 30 mg", "End"]],
    [
      "away and back",
      (ben: TestPage) => (ben.click(1, 3), ben.select(0, 5, 7)),
      ["Dose 5 mg", "End"],
    ],
    [
      "away and back from behind",
      (ben: TestPage) => (ben.click(0, 7), ben.select(0, 7, 5)),
      ["Dose 5 mg", "End"],
    ],
  ] as const;
  it.each(MOVES.flatMap((move) => PAUSES.map((ms) => [move[0], ms, move] as const)))(
    "not once they went %s, after %i ms",
    async (_, ms, [, move, file]) => {
      const all = await at2(PRIVATE[0], ms);
      all.pauses();
      await rest(all, 0);
      move(all.ben);
      all.ben.press("5");
      expect(await settle(all)).toEqual([file, [["Dose 2 mg", false]]]);
    },
  );
  it("nor one that waits, once they went away and back", async () => {
    const all = busy(desk(LINES));
    all.ben.select(0, 5, 7);
    all.ben.press("2");
    await rest(all, 2 * HOLD_MS);
    all.ben.click(1, 3);
    all.ben.select(0, 5, 7);
    all.ben.press("5");
    expect(await settle(all)).toEqual([
      LINES,
      [
        ["Dose 2 mg", false],
        ["Dose 5 mg", false],
      ],
    ]);
  });
  it("nor after they discarded it", async () => {
    const all = await at2(PRIVATE[0], PAUSE_MS);
    all.ben.session.discard(all.ben.session.window!.drafts[0]!);
    all.pauses();
    all.ben.press("5");
    expect(await settle(all)).toEqual([["Dose 5 mg", "End"], []]);
  });
  it("in a suggestion of hers, but not elsewhere in that paragraph", async () => {
    const start = desk(["cat here", "End"]);
    start.does(() => start.ada.propose(0, 0, 3, "bird", "ada"));
    start.ben.pull();
    const all = busy(start);
    press("x", 0, 3)(all.ben);
    await rest(all, 60_000);
    all.pauses();
    await rest(all);
    all.ben.press("y");
    await rest(all);
    expect(waiting(all.ben)).toEqual([["xybird here", false]]);
    all.ben.click(0, 12);
    all.ben.press("!");
    expect(await settle(all)).toEqual([["[cat]{bird} here!", "End"], [["xybird here", false]]]);
  });
  it("and how the page looks there is about the page", async () => {
    const all = await at2(PRIVATE[0], PAUSE_MS);
    all.pauses();
    await rest(all);
    all.ben.take();
    const bold = {
      op: "setRunProperties",
      paragraphId: all.ben.engine.place(0),
      start: 5,
      end: 7,
      properties: [{ localName: "b" }],
    };
    expect(all.ben.session.gateOperations([bold as never], { kind: "body" })).toBeNull();
    all.ben.press("5");
    expect(await settle(all)).toEqual([["Dose 30 mg", "End"], [["Dose 25 mg", false]]]);
  });
});

describe("what they wrote is on a card, so the editor asks nothing of them", () => {
  const KEPT = "kept on a card";
  const WAIT = "collaboration-session-not-ready";
  /** What the editor was told about these keys, once none of them waits. It asks twice about one. */
  const told = async (all: Pick<Desk, "ben" | "wait">, ...keys: string[]) => {
    const { session } = all.ben;
    const [ask, answers] = [session.gateOperations, new Set<unknown>()];
    let count = 0;
    session.gateOperations = (...about) => {
      const answer = ask(...about);
      count += about[0].length > 0 ? 1 : 0;
      answers.add(answer);
      return answer;
    };
    for (const key of keys) all.ben.press(key);
    await rest(all, HOLD_MS + 10);
    session.gateOperations = ask;
    expect(count).toBeGreaterThanOrEqual(keys.length);
    return [...answers];
  };

  it("while it waits, for letters and for keys that delete", async () => {
    const all = busy(desk(LINES));
    all.ben.click(0, 7);
    expect(await told(all, "9", "8", "Backspace", "Delete", "7")).toEqual([KEPT]);
    expect([waiting(all.ben), inFile(all.server)]).toEqual([[["Dose 1097mg", true]], LINES]);
  });
  it("when it can never go in, also after a pause, and not once they went on", async () => {
    const all = await beside((ben) => {
      ben.select(0, 5, 7);
      for (const key of "20") ben.press(key);
    });
    all.ada.replace(0, 5, 7, "30");
    all.ada.push();
    all.pauses();
    await rest(all);
    const { ben, server } = all;
    expect(await told(all, "5", "Backspace", "6")).toEqual([KEPT]);
    expect([ben.drafts, inFile(server)]).toEqual([["Dose 206 mg"], ["Dose 30 mg", "End"]]);
    // Elsewhere it is the document again, and that takes it.
    ben.take();
    ben.click(1, 3);
    expect(await told(all, "s")).toEqual([null]);
    ben.session.discard(ben.session.window!.drafts[0]!);
    ben.click(0, 5);
    expect(await told(all, "1")).toEqual([null]);
    expect([ben.drafts, inFile(server)]).toEqual([[], ["Dose 130 mg", "Ends"]]);
  });

  const BODY = { kind: "body" } as const;
  const asks = (ben: TestPage, ...ops: object[]) => ben.session.gateOperations(ops as never, BODY);
  it("but it does when nothing of it was kept", () => {
    const { ben } = busy(desk(LINES));
    const paragraphId = ben.engine.place(0);
    const properties = [{ localName: "b" }];
    // A look, and what Review decides, wait for the turn.
    const bold = { op: "setRunProperties", paragraphId, start: 0, end: 4, properties };
    expect([asks(ben, bold), asks(ben)]).toEqual([WAIT, WAIT]);
    expect(asks(ben, { op: "deleteText", paragraphId, start: 0, end: 4 })).toBe(WAIT);
    ben.detach();
    expect(asks(ben, { op: "insertText", paragraphId, offset: 0, text: "9" })).toBe(WAIT);
    expect(ben.drafts).toEqual([]);
  });
  it("and when only its letters were", async () => {
    const all = await beside(press("9", 0, 7));
    const { ben } = all;
    const text = { op: "insertText", paragraphId: ben.engine.place(0), offset: 7, text: "8" };
    expect(asks(ben, text, { op: "deleteBlock", blockId: "nowhere" })).toBe(WAIT);
    expect(ben.drafts).toEqual(["Dose 1098 mg"]);
    // The next key is whole.
    expect(await told(all, "7")).toEqual([KEPT]);
  });
});

describe("a comment on her suggestion has only what they wrote there", () => {
  const suggest = (ben: TestPage, text: string) => {
    // The page shows the cursor where the document took it.
    ben.editor.surface!.flushPendingInput();
    const revision = { ...REVISION, author: "ben" };
    const { at, offset } = ben.caret;
    const op = { op: "insertText", paragraphId: ben.engine.place(at), offset, text, revision };
    const scope = { kind: "body" } as const;
    if (ben.session.gateOperations([op as never], scope) !== null) return;
    ben.engine.store.transact(scope, (context) => void context.apply(op as never), {
      actorId: ben.by,
    });
    ben.click(at, offset + text.length);
    ben.session.flushPendingJournals();
  };
  it.each([0, 100, PAUSE_MS - 1])("and not what they write elsewhere after %i ms", async (ms) => {
    for (const isMoved of [true, false]) {
      const all = desk(["cat here", "End"]);
      all.does(() => all.ada.propose(0, 0, 3, "bird", "ada"));
      const { ben, server } = all;
      ben.pull();
      ben.take();
      ben.go();
      ben.click(0, 5);
      suggest(ben, "5");
      expect(ben.drafts).toEqual(["bi5rd here"]);
      await rest(all, ms);
      if (isMoved) ben.click(0, 8);
      suggest(ben, "6");
      const drafts = [...ben.drafts];
      for (let i = 0; i < 4; i += 1) await rest(all);
      expect(ben.drafts).toEqual([]);
      if (isMoved) expect(drafts).toEqual(["bi5rd here"]);
      else expect(drafts).toEqual(["bi56rd here"]);
      expect(inFile(server)[0]).toBe(isMoved ? "[cat]{bird} {6}here" : "[cat]{bird} here");
      expect(elements(server.pkg, "commentRangeStart")).toHaveLength(1);
    }
  });

  const SAYS = [
    ["bi56rd", ["6"]],
    ["b6rd", ["Backspace", "Backspace", "6"]],
    ["bi56d", ["Delete", "6"]],
    ["bi56", ["Delete", "Delete", "6"]],
    ["bi67rd", ["Backspace", "6", "7"]],
    ["bi6d", ["Delete", "Backspace", "Backspace", "6"]],
  ] as const;
  it.each(SAYS.flatMap((each) => [0, 80, PAUSE_MS - 1].map((ms) => [...each, ms] as const)))(
    "%s, with %j after %i ms, also the second time",
    async (says, keys, ms) => {
      const all = desk(["cat here", "End"]);
      all.does(() => all.ada.propose(0, 0, 3, "bird", "ada"));
      const { ben, server } = all;
      ben.pull();
      ben.isSuggesting = true;
      for (const round of [1, 2]) {
        ben.take();
        ben.go();
        press("5", 0, 5)(ben);
        for (const key of keys) {
          // Beside a comment the editor asks for nothing, after each key.
          ben.session.gateOperations([], { kind: "body" });
          await rest(all, ms);
          ben.press(key);
        }
        for (let i = 0; i < 4; i += 1) await rest(all);
        expect([ben.drafts, inFile(server)[0]]).toEqual([[], "[cat]{bird} here"]);
        const comments = elements(server.pkg, "comment").map(wordsIn);
        expect(comments).toEqual(Array.from({ length: round }, () => `bird \u2192 ${says}`));
      }
    },
  );
  it.each([
    ["is all of it", [["Backspace", "Backspace"], ["3"]], ["bird \u2192 b3rd"], []],
    ["is nothing", [["6"], []], [], ["bi56rd here"]],
    ["is nothing", [[], ["Delete", "Delete", "Delete", "6"]], [], ["bi56here"]],
    ["is nothing", [["Backspace", "Backspace"], []], [], ["brd here"]],
  ] as const)(
    "and %s when keys that suggest nothing come in between: %j",
    async (_, [direct, suggested], says, left) => {
      const all = desk(["cat here", "End"]);
      all.does(() => all.ada.propose(0, 0, 3, "bird", "ada"));
      const { ben, server } = all;
      ben.pull();
      ben.take();
      ben.go();
      ben.isSuggesting = true;
      press("5", 0, 5)(ben);
      for (const [isSuggesting, keys] of [
        [false, direct],
        [true, suggested],
      ] as const)
        for (const key of keys) {
          await rest(all, 80);
          ben.isSuggesting = isSuggesting;
          ben.press(key);
        }
      for (let i = 0; i < 4; i += 1) await rest(all);
      expect(inFile(server)[0]).toBe("[cat]{bird} here");
      expect(elements(server.pkg, "comment").map(wordsIn)).toEqual(says);
      expect(ben.drafts).toEqual(left);
    },
  );
  it.each([true, false])(
    "and is nothing when it is over more than that, from the front %s",
    async (is) => {
      const all = desk(["Dose 5 mg", "End"]);
      all.does(() => all.ada.propose(0, 6, 6, "0", "ada"));
      const { ben, server } = all;
      ben.pull();
      expect(inFile(server)[0]).toBe("Dose 5{0} mg");
      ben.take();
      ben.go();
      ben.isSuggesting = true;
      if (is) ben.select(0, 5, 7);
      else ben.select(0, 7, 5);
      for (const key of "25") ben.press(key);
      for (let i = 0; i < 4; i += 1) await rest(all);
      expect([ben.drafts, inFile(server)[0]]).toEqual([["Dose 25 mg"], "Dose 5{0} mg"]);
      expect(elements(server.pkg, "comment")).toEqual([]);
    },
  );
  it("and not what they write where they clicked right away", async () => {
    const all = desk(["cat here", "End"]);
    all.does(() => all.ada.propose(0, 0, 3, "bird", "ada"));
    const { ben, server } = all;
    ben.pull();
    ben.take();
    ben.go();
    ben.click(0, 5);
    suggest(ben, "5");
    // No timer ran since that letter.
    ben.clickWithMouse(0, 8);
    suggest(ben, "6");
    for (let i = 0; i < 4; i += 1) await rest(all);
    expect([ben.drafts, inFile(server)[0]]).toEqual([[], "[cat]{bird} {6}here"]);
    expect(elements(server.pkg, "comment").map(wordsIn)).toEqual(["bird \u2192 bi5rd"]);
  });
});

describe("what did not go in is a draft, and they go on in it where they were", () => {
  /** Ben has the turn and writes. Then his line breaks, and Ada changes something first. */
  const refused = async (
    write: (ben: TestPage) => void,
    { lines = LINES, change = 1, start = desk(lines) } = {},
  ) => {
    const { ben, ada } = start;
    ben.take();
    ben.go();
    write(ben);
    ben.cut();
    start.wait(5000);
    if (change === 0) ada.replace(0, 5, 7, "30");
    else ada.type(1, "The ");
    ada.push();
    ben.back();
    expect(ben.drafts).toHaveLength(1);
    return start;
  };
  const settle = async (all: Desk, ben = all.ben) => {
    for (let i = 0; i < 4; i += 1) await rest({ ...all, ben });
    const file = inFile(all.server);
    all.server.restart();
    expect(inFile(all.server)).toEqual(file);
    return [file.map((line) => line.replaceAll(/\[[^\]]*\]|[{}]/gu, "")), ben.drafts];
  };
  const PAUSES = [0, 80, PAUSE_MS - 1, PAUSE_MS, 60_000];
  const two = press("2", 0, 6);
  const WRITES = [
    ["behind a digit", two, "Dose 1250 mg"],
    ["behind several", press("234", 0, 6), "Dose 123450 mg"],
    [
      "after Backspace",
      (ben: TestPage) => (two(ben), ben.press("3"), ben.press("Backspace")),
      "Dose 1250 mg",
    ],
    ["over a number", (ben: TestPage) => (ben.select(0, 5, 7), ben.press("2")), "Dose 25 mg"],
    ["where they went since", (ben: TestPage) => (two(ben), ben.click(0, 5)), "Dose 5120 mg"],
    [
      "over what they selected since",
      (ben: TestPage) => (two(ben), ben.select(0, 5, 8)),
      "Dose 5 mg",
    ],
    ["over that from behind", (ben: TestPage) => (two(ben), ben.select(0, 8, 5)), "Dose 5 mg"],
    [
      "over two paragraphs",
      (ben: TestPage) => (two(ben), ben.selectOver({ at: 1, offset: 2 }, { at: 0, offset: 5 })),
      "Dose 5",
    ],
  ] as const;
  it.each(WRITES.flatMap((each) => PAUSES.map((ms) => [each[0], ms, each] as const)))(
    "%s, after %i ms",
    async (_, ms, [, write, says]) => {
      for (const change of [0, 1]) {
        const file = change === 0 ? ["Dose 30 mg", "End"] : ["Dose 10 mg", "The End"];
        const all = await refused(write, { change });
        await rest(all, ms);
        all.ben.press("5");
        expect(await settle(all)).toEqual([file, [says]]);
        all.ben.press("6");
        expect(await settle(all)).toEqual([file, [says.replace("5", "56")]]);
        const closed = await refused(write, { change });
        await rest(closed, ms);
        closed.ben.press("5");
        const next = new TestPage(closed.server, "ben", [closed.ben.close()]);
        expect(await settle(closed, next)).toEqual([file, [says]]);
        const gone = await refused(write, { change });
        await rest(gone, ms);
        gone.ben.press("5");
        gone.ben.session.discard(gone.ben.session.window!.drafts[0]!);
        expect(await settle(gone)).toEqual([file, []]);
      }
    },
  );
  const MOVES = [
    ["to the start", (ben: TestPage) => ben.click(0, 0), "5Dose 10 mg", "The End"],
    ["to the number", (ben: TestPage) => ben.select(0, 5, 7), "Dose 5 mg", "The End"],
    ["to the number from behind", (ben: TestPage) => ben.select(0, 7, 5), "Dose 5 mg", "The End"],
    [
      "away and back",
      (ben: TestPage) => {
        const { at, offset } = ben.caret;
        ben.click(1, 2);
        ben.click(at, offset);
      },
      "Dose 150 mg",
      "The End",
    ],
    ["to another paragraph", (ben: TestPage) => ben.click(1, 0), "Dose 10 mg", "5The End"],
  ] as const;
  it.each(MOVES.flatMap((move) => PAUSES.map((ms) => [move[0], ms, move] as const)))(
    "not once they went %s, after %i ms",
    async (_, ms, [, move, ...file]) => {
      const all = await refused(two);
      await rest(all, ms);
      move(all.ben);
      all.ben.press("5");
      expect(await settle(all)).toEqual([file, ["Dose 120 mg"]]);
    },
  );
  const GOES_ON = [
    [["5"], "Dose 1250 mg"],
    [["5", "6"], "Dose 12560 mg"],
    [["5", "Backspace"], "Dose 120 mg"],
    [["5", "Backspace", "7"], "Dose 1270 mg"],
    [["Backspace"], "Dose 10 mg"],
    [["Backspace", "7"], "Dose 170 mg"],
  ] as const;
  /** Ada puts the paragraph at the end of the one before, or takes all of it away first. */
  const without = async (isEmptied: boolean) => {
    const all = desk(["First ", "Dose 10 mg", "End"]);
    const { ben, ada } = all;
    ben.take();
    ben.go();
    press("2", 1, 6)(ben);
    ben.cut();
    all.wait(5000);
    if (isEmptied) ada.erase(1, 0, 10);
    ada.join(0);
    ada.push();
    ben.back();
    // The editor puts the cursor where that text is now, or somewhere else when it is gone.
    const to = ben.session.remoteSelectionMove()?.to.head;
    const lines = ben.engine.port.paragraphs();
    const at = Math.max(
      0,
      lines.findIndex(({ nodeId }) => nodeId === to?.nodeId),
    );
    ben.click(at, to?.offset ?? lines[at]!.text.length);
    expect(ben.drafts).toEqual(["Dose 120 mg"]);
    return { all, file: [isEmptied ? "First " : "First Dose 10 mg", "End"], isEmptied };
  };
  const IS_EMPTIED = [false, true];
  it.each(
    GOES_ON.flatMap((each) =>
      IS_EMPTIED.flatMap((is) => PAUSES.map((ms) => [...each, is, ms] as const)),
    ),
  )("also when the paragraph is gone: %j makes %s, emptied %s, after %i ms", async (...each) => {
    const [keys, says, is, ms] = each;
    for (const isClosed of [false, true]) {
      const { all, file } = await without(is);
      await rest(all, ms);
      for (const key of keys) all.ben.press(key);
      const ben = isClosed ? new TestPage(all.server, "ben", [all.ben.close()]) : all.ben;
      expect(await settle(all, ben)).toEqual([file, [says]]);
      if (isClosed) continue;
      ben.press("8");
      const [after, [draft, ...more]] = (await settle(all, ben)) as [string[], string[]];
      expect([after, more]).toEqual([file, []]);
      expect(draft?.replace("8", "")).toBe(says);
      ben.session.discard(ben.session.window!.drafts[0]!);
      expect(await settle(all, ben)).toEqual([file, []]);
    }
  });
  it.each(IS_EMPTIED)("and has nothing of the others, emptied %s", async (is) => {
    const { all, file } = await without(is);
    const { ben } = all;
    const { at, offset } = ben.caret;
    const paragraphId = ben.engine.place(at);
    const split = { op: "splitParagraph", paragraphId, offset } as const;
    expect(ben.session.gateOperations([split], { kind: "body" })).not.toBeNull();
    ben.press("5");
    expect(await settle(all)).toEqual([file, ["Dose 12", "50 mg"]]);
    for (let i = 0; i < 12; i += 1) ben.press("Backspace");
    expect(await settle(all)).toEqual([file, ["Dose 12", "0 mg"]]);
    ben.press("5");
    expect(await settle(all)).toEqual([file, ["Dose 12", "50 mg"]]);
  });
  it.each(IS_EMPTIED.flatMap((is) => PAUSES.map((ms) => [is, ms] as const)))(
    "but not once they went elsewhere, emptied %s, after %i ms",
    async (is, ms) => {
      const { all, file } = await without(is);
      await rest(all, ms);
      all.ben.click(1, 0);
      all.ben.press("5");
      expect(await settle(all)).toEqual([[file[0], "5End"], ["Dose 120 mg"]]);
    },
  );
  it("inside a suggestion with struck text before it", async () => {
    const start = desk(LINES);
    start.does(() => start.ada.propose(0, 5, 7, "20", "ada"));
    start.ben.pull();
    const all = await refused(press("2", 0, 11), { start });
    all.ben.press("5");
    const [, drafts] = await settle(all);
    expect(drafts).toEqual(["Dose 20 m25g"]);
  });
  it("with a key that waited when it was refused", async () => {
    const all = desk(LINES);
    const { ben, ada, wait } = all;
    ben.take();
    ben.go();
    two(ben);
    ben.cut();
    wait(5000);
    ada.replace(0, 5, 7, "30");
    ada.push();
    ben.isCut = false;
    ben.session.lost();
    ben.press("5");
    ben.back();
    expect(await settle(all)).toEqual([["Dose 30 mg", "End"], ["Dose 1250 mg"]]);
  });
});

describe("a window that closes keeps every key", () => {
  const next = async (all: Awaited<ReturnType<typeof beside>>) => {
    const ben = new TestPage(all.server, "ben", [all.ben.close()]);
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest({ ...all, ben });
    expect(inFile(all.server)).toEqual(LINES);
    return waiting(ben);
  };
  it("also one the editor has not put in yet", async () => {
    const all = await beside(press("no", 0, 5));
    all.ben.typeSoon("w");
    expect(await next(all)).toEqual([["Dose now10 mg", false]]);
  });
  it("in the draft it belongs to, after a pause", async () => {
    const all = await beside(press("no", 0, 5));
    await rest(all);
    all.ben.press("w");
    expect(await next(all)).toEqual([["Dose now10 mg", false]]);
  });
  it.each([
    ["over what was selected", "25", "Dose 25 mg"],
    ["and what they took back", ["2", "5", "Backspace", "6"], "Dose 26 mg"],
    ["and only a deletion", ["Backspace"], "Dose  mg"],
    ["and a deletion before the letters", ["Backspace", "2", "5"], "Dose 25 mg"],
  ] as const)("%s", async (_, all, says) => {
    for (const [from, to] of [
      [5, 7],
      [7, 5],
    ] as const) {
      const start = busy(desk(LINES));
      start.ben.select(0, from, to);
      for (const key of all) start.ben.press(key);
      expect(await next(start)).toEqual([[says, false]]);
    }
  });
  it("over two paragraphs, in the first of them", async () => {
    const start = busy(desk(LINES));
    start.ben.selectOver({ at: 1, offset: 1 }, { at: 0, offset: 7 });
    for (const key of "25") start.ben.press(key);
    expect(await next(start)).toEqual([["Dose 1025", false]]);
  });
  it("and what was about someone else's suggestion is never a comment there", async () => {
    const start = desk(LINES);
    start.does(() => start.ada.propose(0, 5, 7, "20", "ada"));
    start.ben.pull();
    start.ada.pull();
    const ben = new TestPage(start.server, "ben", [
      {
        waiting: [],
        drafts: [
          {
            edit: "old/1",
            paragraph: start.ada.place(0),
            text: "Dose 25 mg",
            at: 7,
            content: elements(start.server.pkg, "p")[0]!,
            over: true,
          },
        ],
      },
    ]);
    press("!", 1, 3)(ben);
    for (let i = 0; i < 3; i += 1) await rest({ ...start, ben });
    expect([waiting(ben), inFile(start.server)]).toEqual([
      [["Dose 25 mg", false]],
      ["Dose [10]{20} mg", "End!"],
    ]);
    expect(elements(start.server.pkg, "commentRangeStart")).toEqual([]);
  });
});

describe("nothing stands inside someone else's suggestion, or twice in one word", () => {
  it.each([
    ["a word with blanks", 5, " NEW ", "bi NEW rd here"],
    ["a blank", 5, " ", "bi rd here"],
    ["a dash", 5, "\u2013", "bi\u2013rd here"],
    ["between its halves", 3, " x ", " x bird here"],
  ] as const)("%s", async (_, offset, text, says) => {
    const start = desk(["cat here", "End"]);
    start.does(() => start.ada.propose(0, 0, 3, "bird", "ada"));
    start.ben.pull();
    const file = inFile(start.server);
    expect(file[0]).toBe("[cat]{bird} here");
    const all = busy(start);
    press(text, 0, offset)(all.ben);
    await rest(all, HOLD_MS + 10);
    all.pauses();
    for (let i = 0; i < 3; i += 1) await rest(all);
    expect([waiting(all.ben), inFile(all.server)]).toEqual([[[says, false]], file]);
  });
  it.each([
    ["two letters", ["D|", "A"], ["Dos|", "B"]],
    ["a letter and the end of it", ["Do|", "o"], ["Dose|", "s"]],
  ] as const)("%s in one word", async (_, one, other) => {
    const { ben, drafts, server } = await writesAll("Dose 10 mg", [one, other]);
    expect(waiting(ben)).toEqual(drafts.map((draft) => [draft, false]));
    expect(inFile(server)).toEqual(LINES);
  });
});

describe("a key takes away a whole letter of a draft", () => {
  it.each([
    ["a face", "😀"],
    ["a family", "👩‍👩‍👧"],
    ["a flag", "🇮🇱"],
    ["a letter with its accent", "e\u0301"],
    ["an ordinary one", "x"],
  ])("%s", async (_, letter) => {
    const over = await beside((ben) => {
      ben.select(0, 5, 7);
      ben.replace(0, 5, 7, "a");
      ben.replace(0, 5, 7, letter);
      ben.press("Backspace");
    });
    expect(over.ben.drafts).toEqual(["Dose a mg"]);
    const behind = await beside((ben) => {
      ben.click(0, 5);
      ben.press("a");
    });
    behind.ben.type(letter, 0, 5);
    behind.ben.press("Backspace");
    expect(behind.ben.drafts).toEqual(["Dose a10 mg"]);
  });
});

const SEEDS = Number(process.env["SEEDS"] ?? 60);
const FIRST = Number(process.env["FIRST"] ?? 1);
/** Ada writes other numbers while Ben changes digits, at any moment. */
async function numbers(seed: number) {
  let last = seed;
  const rnd = (n: number) => {
    last = (Math.imul(last ^ (last >>> 15), 2246822519) + 374761393) | 0;
    return ((last ^ (last >>> 13)) >>> 0) % n;
  };
  const all = busy(desk(["Dose 100 mg", "Take 200 ml", "End"]));
  const { ada, ben, server } = all;
  const written = new Set(["100", "200"]);
  const over = new Set<string>();
  const did: string[] = [];
  let count = 300;
  const numberIn = (text: string) => /\d+/u.exec(text);
  const adds = () => {
    const at = rnd(2);
    ada.pull();
    const found = numberIn(ada.texts[at]!);
    if (found === null) return;
    written.add(String((count += 1)));
    // What was in the file she can write over.
    for (const each of marked(ada.pkg)[at]!.match(/\d+/gu) ?? []) over.add(each);
    if (/\[\d+\] /u.test(marked(ada.pkg)[at]!)) over.add("");
    ada.replace(at, found.index, found.index + found[0].length, String(count));
    ada.push();
    if (rnd(2) === 0) ben.pull();
    did.push(`Ada ${count}`);
  };
  const at = rnd(2);
  /** Cards that must be there at the end, or their number in the file. */
  const kept: string[] = [];
  const writes = async () => {
    const number = numberIn(ben.texts[at]!)!;
    const { length } = number[0];
    let now = number[0];
    let place = rnd(length + 1);
    if (rnd(3) === 0) {
      const ends = [number.index, number.index + length] as const;
      if (rnd(2) === 0) ben.select(at, ends[0], ends[1]);
      else ben.select(at, ends[1], ends[0]);
      [now, place] = ["", 0];
    } else ben.click(at, number.index + place);
    did.push(`Ben at ${place}`);
    for (let i = 1 + rnd(4); i > 0; i -= 1) {
      const isBack = place > 0 && rnd(4) === 0;
      const key = isBack ? "Backspace" : String(rnd(10));
      ben.press(key);
      now = now.slice(0, isBack ? place - 1 : place) + (isBack ? "" : key) + now.slice(place);
      place += isBack ? -1 : 1;
      written.add(now);
      did.push(`Ben ${key}`);
      if (rnd(2) === 0) adds();
      if (rnd(6) === 0) {
        all.pauses();
        did.push("turn");
      }
      const ms = [0, 30, 400, 1500, 2100, 9000][rnd(6)]!;
      did.push(`${ms} ms`);
      await rest(all, ms);
    }
    return now;
  };
  let now = await writes();
  // He goes away, and comes back to the number that the page shows.
  if (rnd(2) === 0 && /^\D*\d+\D*$/u.test(ben.marked[at]!) && !/[[{]/u.test(ben.marked[at]!)) {
    if (ben.drafts.some((line) => line.includes(` ${now} `))) kept.push(now);
    ben.click(2, 1);
    now = await writes();
  }
  kept.push(now);
  if (rnd(2) === 0) adds();
  await rest(all, [0, HOLD_MS, 5000][rnd(3)]);
  all.pauses();
  for (let i = 0; i < 4; i += 1) await rest(all);
  const file = inFile(server);
  const read = [/\[[^\]]*\]|[{}]/gu, /\{[^}]*\}|[[\]]/gu].flatMap((gone) =>
    file.flatMap((line) => line.replaceAll(gone, "").match(/\d+/gu) ?? []),
  );
  const faults = read.filter((each) => !written.has(each));
  const isThere = kept.every(
    (each) =>
      over.has(each) ||
      [...file, ...ben.drafts].some((line) =>
        line.replaceAll(/\[[^\]]*\]|[{}]/gu, "").includes(` ${each} `),
      ),
  );
  return {
    faults: faults.length > 0 || !isThere ? [{ seed, did, file, drafts: ben.drafts, kept }] : [],
    isCard: ben.drafts.length > 0,
  };
}
it("never makes a number that nobody wrote, whenever the turn comes", async () => {
  const [faults, cards]: [unknown[], boolean[]] = [[], []];
  for (let seed = FIRST; seed < FIRST + SEEDS * 5; seed += 1) {
    const made = await numbers(seed);
    faults.push(...made.faults);
    cards.push(made.isCard);
  }
  expect(faults.slice(0, 4)).toEqual([]);
  const { length } = cards.filter(Boolean);
  expect([length > SEEDS / 2, length < SEEDS * 4.5]).toEqual([true, true]);
});
