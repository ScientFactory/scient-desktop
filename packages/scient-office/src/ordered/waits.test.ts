import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { smallFile } from "../testPeers.ts";
import { DECISIONS, inFile, marked, seedRanges, TestPage, withPage } from "./testPage.ts";
import { isText, type WordNode } from "../word/tree.ts";
import { elements, TestServer, TestWindow } from "./testRoom.ts";
import type { WordLeft } from "./window.ts";

// Ada and an agent work, and Ben writes, decides and goes back while his editor closes, his line
// breaks or the turn is not his. Every word is another one, so that nothing can go unnoticed.

const SEEDS = Number(process.env["SEEDS"] ?? 60);

const STEPS = 60;

beforeEach(() => {
  vi.useFakeTimers();
  withPage();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function random(from: number) {
  let seed = from;
  return (n: number) => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 374761393) | 0;
    return ((seed ^ (seed >>> 13)) >>> 0) % n;
  };
}
/** Suggestions that stand together, as one reads them. */
const groupsIn = (lines: ReadonlyArray<string>) =>
  lines.flatMap((line) => line.match(/(?:\[[^\]]*\]|\{[^}]*\})+/gu) ?? []);

/** Of each letter in a paragraph, whether it is suggested. */
function newIn({ pkg, place }: TestWindow, at: number): boolean[] {
  const id = place(at);
  const go = (node: WordNode, isNew: boolean): boolean[] =>
    isText(node)
      ? [...node.value].map(() => isNew)
      : node.children.flatMap((child) => go(child, isNew || node.localName === "ins"));
  return elements(pkg, "p")
    .filter((each) => each.id === id)
    .flatMap((each) => go(each, false));
}

async function run(seed: number, canUndo: boolean, file: Uint8Array) {
  const rnd = random(seed);
  const some = <T>(list: ReadonlyArray<T>) => list[rnd(list.length)]!;
  const server = new TestServer(file.slice());
  const [ada, agent] = [new TestWindow(server, "ada"), new TestWindow(server, "agent")];
  let ben = new TestPage(server, "ben");
  const faults: string[] = [];
  const did: Record<string, number> = {};
  const trail: string[] = [];
  const words = { ada: [] as string[], agent: [] as string[], ben: [] as string[] };
  let [count, away, cut, undone] = [0, false, false, false];
  /** What Ben had in his window, and between when and when it came. */
  let screens = [{ from: 0, at: 0, says: ben.marked }];
  const look = (from = server.clock) => {
    const says = ben.marked;
    if (screens.at(-1)!.says.join() !== says.join()) screens.push({ from, at: server.clock, says });
  };
  /** What is painted now. It takes a frame or two. */
  const painted = () => {
    const first = screens.findLastIndex(({ at }) => at <= server.clock - 40);
    const last = screens.findLastIndex(({ from }) => from <= server.clock - 16);
    return screens.slice(Math.max(0, first), last + 1).flatMap(({ says }) => groupsIn(says));
  };
  /** What he saw each time he decided, until that is done. */
  let decisions: string[][] = [];
  /** His own words in what he said yes or no to. That can also wait, and never go in. */
  const refused = new Set<string>();
  const fault = (what: string) => {
    faults.push(`${what} [${seed}: ${trail.slice(-12).join(", ")}]`);
  };
  const word = (by: keyof typeof words) => {
    const made = `${by[0]}00${(count += 1)}z`;
    words[by].push(made);
    return made;
  };

  const { hear } = Object.getPrototypeOf(ada) as TestWindow;
  let [isWriting, isWanted] = [false, false];
  ada.hear = (heard) => {
    if ("give" in heard && isWriting) {
      isWanted = true;
      if (rnd(2) === 0) server.room.turns.hear(ada.by, { busy: true });
    } else hear.call(ada, heard);
  };
  const pause = () => {
    isWriting = false;
    if (isWanted && ada.turn !== null) ada.hear({ give: { patient: false, waited: 0 } });
    isWanted = false;
  };

  let groups = groupsIn(marked(server.pkg));
  const check = () => {
    const now = marked(server.pkg);
    const text = now.join("\n");
    for (const each of words.ada) if (!text.includes(each)) fault(`Ada's ${each} is gone`);
    if (!undone)
      for (const each of words.agent)
        if (!text.includes(each)) fault(`the agent's ${each} is gone`);
  };
  /** Looks at every change as it goes in. */
  const watch = () => {
    const raw = server.room.submit.bind(server.room);
    server.room.submit = (change, by) => {
      const no = raw(change, by);
      const now = groupsIn(marked(server.pkg));
      const writes = change.effects.some(
        (each) => each.kind === "spliceText" && each.insert !== "",
      );
      if (no === null && change.by.startsWith("ben") && !writes && !change.back) {
        const left = [...now];
        const gone = groups.filter((each) => {
          const at = left.indexOf(each);
          if (at >= 0) left.splice(at, 1);
          return at < 0;
        });
        const own = /\{[^}]*b00\d+z[^}]*\}/gu;
        const isSeen = (what: string) =>
          decisions.some((seen) => seen.some((each) => each.includes(what)));
        for (const each of gone) {
          for (const [made] of each.matchAll(/b00\d+z/gu)) refused.add(made);
          // His own can stand right beside another one, and stay when that goes.
          const pieces = (each.match(own) ?? []).filter((piece) => !now.join().includes(piece));
          for (const what of [each.replace(own, ""), ...pieces])
            if (what !== "" && !isSeen(what))
              fault(`decided ${what}, and saw ${JSON.stringify(decisions)}`);
        }
      }
      const isBen = no === null && change.by.startsWith("ben") && !change.back;
      const isMarked = change.effects.some(
        (each) =>
          each.kind === "putNode" &&
          "qname" in each.descriptor &&
          each.descriptor.qname.localName === "ins",
      );
      if (isBen && isMarked && writes) did["goes in later"] = (did["goes in later"] ?? 0) + 1;
      groups = now;
      return no;
    };
  };
  watch();

  const wait = async (ms: number) => {
    for (let left = ms; left > 0;) {
      // Keep the half-second delivery cadence while anything can change. Once an idle
      // tick has drained the page, advance both clocks through the quiet interval at once.
      const idle =
        left < ms &&
        vi.getTimerCount() === 0 &&
        server.room.turns.until === null &&
        ben.sent.length === 0;
      const step = idle ? left : Math.min(500, left);
      await vi.advanceTimersByTimeAsync(step);
      server.clock += step;
      left -= step;
      // What its own timers did can be painted by now.
      if (!away) look(server.clock - step);
      server.room.turns.tick();
      if (!cut && !away) ben.go();
      if (!away) look();
    }
  };
  const other = (who: TestWindow, act: () => unknown) => {
    if (who !== ada) pause();
    who.take();
    if (who.turn === null) return false;
    act();
    who.push();
    if (!cut && !away && rnd(3) > 0) ben.go();
    return true;
  };
  const direct = (who: TestWindow, by: "ada" | "agent") => {
    const made = word(by);
    const at = rnd(who.texts.length);
    const isDone = other(who, () =>
      rnd(2) === 0 ? who.type(at, `${made} `) : who.type(at, ` ${made}`, who.texts[at]!.length),
    );
    // She was away for too long herself, and the turn was not hers any more.
    who.pull();
    const isKept = who.drafts.some((text) => text.includes(made));
    if (!isDone || isKept) words[by].pop();
    return isDone && !isKept;
  };
  const suggest = (who: TestWindow, author: string) =>
    other(who, () => {
      const at = rnd(who.texts.length);
      const digits = [...who.texts[at]!.matchAll(/(?<![a-z\d])\d+/gu)];
      if (digits.length === 0) return;
      const { index, 0: number } = some(digits);
      const end = index + number.length;
      // What is new goes at once when its author takes it out, and what comes after it moves.
      const isNew = newIn(who, at);
      const first = Math.max(index, isNew.lastIndexOf(true, end - 1) + 1);
      const from = rnd(3) === 0 || first === end ? end : first + rnd(end - first);
      who.propose(at, from, end, String(rnd(9) + 1), author);
    });
  const acts: Record<string, () => unknown> = {
    ada: () => direct(ada, "ada"),
    agent: () => direct(agent, "agent"),
    "ada suggests": () => suggest(ada, "Ada"),
    "ada suggests again": () => suggest(ada, "Ada"),
    "agent suggests": () => suggest(agent, "Agent"),
    "ada writes": () => {
      ada.take();
      isWriting = ada.turn !== null;
      return isWriting;
    },
    "ada pauses": () => (pause(), true),
    ben: () => {
      if (away) return false;
      const at = rnd(ben.texts.length);
      const isEnd = rnd(2) === 0;
      ben.click(at, isEnd ? ben.texts[at]!.length : 0);
      const made = word("ben");
      for (const key of isEnd ? ` ${made}` : `${made} `) ben.press(key);
      return true;
    },
    /** He types over a number. It stays selected while his letters do not go in. */
    "ben over": async () => {
      const at = rnd(ben.texts.length);
      const number = () => /\b[123]0\b/u.exec(ben.texts[at]!)?.index;
      let start = number();
      if (away || start === undefined) return false;
      ben.select(at, start, start + 2);
      let isIn = false;
      for (const key of word("ben")) {
        await Promise.resolve();
        // What he wrote before can have gone in ahead of it, or in its place.
        start = number();
        if (!isIn && start === undefined) {
          isIn = true;
          ben.click(at, ben.texts[at]!.length);
        }
        if (isIn) ben.press(key);
        else if (ben.replace(at, start!, start! + 2, key)) {
          isIn = true;
          ben.click(at, start! + 1);
        }
      }
      return true;
    },
    "ben beside": async () => {
      if (away || cut || acts["ada writes"]!() !== true) return false;
      await wait(100);
      for (let times = rnd(3); times >= 0; times -= 1) {
        await acts[some(["ben", "ben", "ben over"])]!();
        await wait(some([700, 2500, 5000]));
      }
      if (rnd(3) === 0) direct(ada, "ada");
      if (rnd(4) > 0) pause();
      return true;
    },
    decide: () => {
      const keys = away ? [] : ben.editor.getReviewItems!().map(({ key }) => key);
      if (keys.length === 0) return false;
      decisions.push(painted());
      for (const [made] of groupsIn(ben.marked)
        .join()
        .matchAll(/b00\d+z/gu))
        refused.add(made);
      const how = some(Object.keys(DECISIONS));
      DECISIONS[how]!(ben, some(["accept", "reject"]), rnd(2) === 0 ? keys : [some(keys)]);
      return true;
    },
    undo: () => {
      if (away || !canUndo) return false;
      undone = true;
      return ben.session[rnd(3) === 0 ? "redo" : "undo"]();
    },
    "let go": () => {
      if (away) return false;
      ben.detach();
      return (away = true);
    },
    "take up": () => {
      if (!away) return false;
      if (!cut) ben.pull();
      ben.attach();
      away = false;
      return true;
    },
    cut: () => {
      if (cut) return false;
      ben.cut();
      return (cut = true);
    },
    back: () => {
      if (!cut) return false;
      ben.back();
      cut = false;
      return true;
    },
    close: async () => {
      if (away) return false;
      const left: WordLeft = ben.close();
      if (rnd(2) === 0) await wait(some([100, 6000]));
      ben = new TestPage(server, "ben", [left]);
      cut = false;
      look();
      // Nobody has seen this one yet.
      await wait(100);
      return true;
    },
    restart: () => {
      if (cut || isWriting) return false;
      server.restart();
      watch();
      ben.session.lost();
      ben.back();
      return true;
    },
    wait: () => wait(some([10, 20, 100, 700, 2500, 6000])),
    "wait too": () => wait(some([20, 700, 2500])),
  };

  for (let step = 0; step < STEPS; step += 1) {
    const name = some(Object.keys(acts));
    trail.push(name);
    if ((await acts[name]!()) !== false) did[name] = (did[name] ?? 0) + 1;
    if (!away) look();
    check();
  }
  // Everyone stops, and everything is there again.
  trail.push("end");
  pause();
  if (cut) ben.back();
  if (away) acts["take up"]!();
  cut = false;
  await wait(40_000);
  check();
  const { window, turn } = ben.session;
  if (window!.pending.length > 0) fault("something still waits");
  const final = marked(server.pkg);
  if (JSON.stringify(ben.marked) !== JSON.stringify(final)) fault("the copies differ");
  if (JSON.stringify(inFile(server)) !== JSON.stringify(final))
    fault("the file says something else");
  const all = [...final, ...ben.drafts].join("\n");
  if (!undone)
    for (const each of words.ben)
      if (!all.includes(each) && !refused.has(each)) fault(`Ben's ${each} is lost: ${all}`);
  // What is struck out says so once more.
  const read = final.join("\n").replaceAll(/\[[^\]]*\]/gu, "");
  for (const each of words.ben)
    if (read.split(each).length > 2) fault(`Ben's ${each} went in twice: ${all}`);
  agent.take();
  await wait(6000);
  if (agent.turn === null) fault(`nobody else gets the turn (${turn.number})`);
  ben.close();
  decisions = [];
  return { faults, did };
}

it("leaves alone what is typed elsewhere on the page", () => {
  const server = new TestServer(smallFile(["10 mg"]));
  const [ada, ben] = [new TestWindow(server, "ada"), new TestPage(server, "ben")];
  const wait = () => {
    vi.advanceTimersByTime(3000);
    server.clock += 3000;
  };
  ada.take();
  // Without the turn he can write in the chat, and nobody is asked for anything.
  expect([ben.pressElsewhere("a"), ben.said, ben.session.turn.isHeld]).toEqual([true, [], false]);
  ben.press("1");
  wait();
  expect([ben.session.turn.isMine, ben.marked]).toEqual([true, ["110 mg"]]);
  wait();
  // With the turn it is no sign that he goes on in the document.
  ben.pressElsewhere("b");
  ada.take();
  expect(ben.session.turn.isMine).toBe(false);
});

describe.each([false, true])("everything that can come between, with undo: %s", (canUndo) => {
  const did: Record<string, number> = {};
  let ran = 0;
  afterAll(() => {
    if (ran !== SEEDS) return;
    const wanted = [
      "ben",
      "decide",
      "let go",
      "take up",
      "cut",
      "back",
      "close",
      "restart",
      "goes in later",
    ];
    for (const name of wanted) expect([name, did[name]! > SEEDS / 4]).toEqual([name, true]);
  });
  it.each(seedRanges(SEEDS, 10))(
    "loses nothing and decides nothing unseen from seed $first",
    async ({ first, end }) => {
      const faults: string[] = [];
      const file = smallFile(["Give 10 mg now", "Take 20 ml", "End 30"]);
      for (let seed = first; seed < end; seed += 1) {
        const made = await run(seed, canUndo, file);
        faults.push(...made.faults);
        ran += 1;
        for (const [name, n] of Object.entries(made.did)) did[name] = (did[name] ?? 0) + n;
      }
      expect(faults.slice(0, 6)).toEqual([]);
    },
  );
});
