// oxlint-disable effecttsgo/global-timers -- the clock is the test's own.
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { Turn, type Waiting } from "./turn.ts";
import { ANSWER_MS, LOST_MS, Turns } from "./turns.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A server and windows with a line between them that takes `delay` each way. */
function room(delay = 10) {
  const windows = new Map<string, { turn: Turn; isThere: boolean }>();
  const did: string[] = [];
  const turns: Turns = new Turns((by, word) => {
    setTimeout(() => {
      const to = windows.get(by);
      if (to?.isThere) to.turn.hear(word);
    }, delay);
  });
  const open = (by: string, isAgent = false) => {
    const window = { isThere: true } as { turn: Turn; isThere: boolean };
    const say = (answer: Parameters<Turns["hear"]>[1]) =>
      void setTimeout(() => window.isThere && turns.hear(by, answer), delay);
    const flush = () => void did.push(`${by} sends`);
    window.turn = new Turn({ say, flush, isAgent });
    windows.set(by, window);
    const does = (what: string, more: Partial<Waiting> = {}) =>
      window.turn.do({ run: () => did.push(`${by} ${what}`), ...more });
    const types = (what: string) => does(what, { beside: () => did.push(`${by} ${what} beside`) });
    return { does, types, window, turn: window.turn };
  };
  const wait = (ms: number) => void vi.advanceTimersByTime(ms);
  return { turns, did, open, wait };
}

it("gives the turn to whoever types first, at once", () => {
  const { did, open, wait } = room();
  const a = open("a");
  a.types("1");
  expect(did).toEqual([]);
  wait(20);
  a.types("2");
  expect([did, a.turn.isMine]).toEqual([["a 1", "a 2"], true]);
});

it("passes it on after a pause, when everything is sent, and keeps every letter in order", () => {
  const { did, open, wait } = room();
  const [a, b] = [open("a"), open("b")];
  a.types("1");
  wait(3000);
  b.types("2");
  b.types("3");
  // This one is still hers, for she has not heard yet.
  a.types("4");
  wait(9);
  expect(did).toEqual(["a 1", "a 4"]);
  wait(4000);
  // He typed while she did, so his are beside; the next one goes in.
  expect(did.slice(2)).toEqual(["b 2 beside", "b 3 beside"]);
  b.types("5");
  wait(100);
  a.types("6");
  wait(100);
  expect(did.slice(4)).toEqual(["a sends", "b 5", "a 6 beside"]);
});

it("holds what is typed after it was given away until it is back", () => {
  const { did, open, wait } = room(100);
  const [a, b] = [open("a"), open("b")];
  a.types("1");
  wait(5000);
  b.types("2");
  wait(200);
  expect([did, a.turn.isMine]).toEqual([["a 1", "a sends"], false]);
  a.types("3");
  a.types("4");
  wait(200);
  expect(did).toEqual(["a 1", "a sends", "b 2", "a 3 beside", "a 4 beside"].slice(0, 3));
  wait(400);
  expect(did).toEqual(["a 1", "a sends", "b 2", "a 3 beside", "a 4 beside"]);
});

describe("an agent", () => {
  const agent = (room_: ReturnType<typeof room>) => room_.open("agent", true);
  it("goes in when the person pauses for a second, and gives the turn back", () => {
    const all = room();
    const [a, it_] = [all.open("a"), agent(all)];
    a.types("1");
    all.wait(20);
    it_.does("works", { patient: true });
    for (let i = 0; i < 5; i += 1) {
      all.wait(400);
      a.types("x");
    }
    expect(all.did).not.toContain("agent works");
    all.wait(900);
    expect(all.did).not.toContain("agent works");
    all.wait(200);
    expect(all.did.slice(-3)).toEqual(["a sends", "agent works", "agent sends"]);
    all.wait(50);
    expect(a.turn.isMine).toBe(true);
  });
  it("takes half a second when it has waited for ten", () => {
    const all = room();
    const [a, it_] = [all.open("a"), agent(all)];
    a.types("1");
    all.wait(20);
    it_.does("works", { patient: true });
    for (let i = 0; i < 16; i += 1) {
      all.wait(600);
      a.types("x");
    }
    expect(all.did).not.toContain("agent works");
    all.wait(600);
    a.types("y");
    all.wait(600);
    expect(all.did).toContain("agent works");
  });
  it("goes after a person who types", () => {
    const all = room();
    const [a, it_, b] = [all.open("a"), agent(all), all.open("b")];
    a.types("1");
    all.wait(100);
    it_.does("works", { patient: true });
    all.wait(100);
    all.wait(1800);
    b.types("2");
    all.wait(100);
    expect(all.did.indexOf("b 2")).toBeGreaterThan(0);
  });
});

describe("a window that says no more", () => {
  it("loses the turn after five seconds, and what others typed goes beside after two", () => {
    const { did, open, wait } = room();
    const [a, b] = [open("a"), open("b")];
    a.types("1");
    wait(100);
    a.window.isThere = false;
    b.types("2");
    wait(1990);
    expect(did).toEqual(["a 1"]);
    wait(20);
    expect(did).toEqual(["a 1", "b 2 beside"]);
    b.types("3");
    wait(2100);
    b.types("4");
    wait(ANSWER_MS - 4110 + 40);
    expect(did.at(-1)).not.toBe("b 4 beside");
  });
  it("loses it before letters go beside when its line broke, as when it closed", () => {
    const { turns, did, open, wait } = room();
    const [a, b] = [open("a"), open("b")];
    a.types("1");
    wait(100);
    a.window.isThere = false;
    turns.leave("a");
    for (let i = 0; i < 25; i += 1) {
      b.types(String(i));
      wait(100);
      turns.tick();
    }
    expect(did.slice(1)).toEqual(Array.from({ length: 25 }, (_, i) => `b ${i}`));
  });
  it("loses it in time for whoever began to type before its line broke", () => {
    const { turns, did, open, wait } = room(100);
    const [a, b] = [open("a"), open("b")];
    a.types("1");
    wait(500);
    a.window.isThere = false;
    b.types("2");
    wait(900);
    turns.leave("a");
    // The server looks when there is something to decide, and not only now and then.
    wait(turns.until! - vi.getMockedSystemTime()!.getTime());
    turns.tick();
    wait(100);
    expect(did).toEqual(["a 1", "b 2"]);
  });
  it("has it still when it comes back in time", () => {
    const { turns, open, wait } = room();
    const [a, b] = [open("a"), open("b")];
    a.types("1");
    wait(100);
    turns.leave("a");
    a.turn.lost();
    b.does("2", { patient: true });
    wait(LOST_MS - 100);
    turns.tick();
    a.turn.back(true);
    wait(100);
    expect(a.turn.isMine).toBe(true);
    expect(b.turn.isMine).toBe(false);
  });
});

it("tells when something waits, and once nothing does, however that ends", () => {
  const said: boolean[] = [];
  const turn: Turn = new Turn({
    say: () => {},
    flush: () => {},
    onWaiting: () => void said.push(turn.isWaiting),
  });
  const run = () => void expect(turn.isWaiting).toBe(true);
  turn.do({ run });
  turn.do({ run });
  expect(said).toEqual([true]);
  turn.hear({ turn: 1 });
  expect(said).toEqual([true, false]);
  turn.back(false);
  turn.do({ run, beside: () => {} });
  turn.hear({ busy: true });
  expect(said).toEqual([true, false, true, false]);
  turn.do({ run });
  // Without a place beside, it waits for a pause.
  turn.hear({ busy: true });
  expect(said).toEqual([true, false, true, false, true]);
  turn.drop();
  expect(said).toEqual([true, false, true, false, true, false]);
  turn.destroy();
});

it("counts nothing as undone while only the turn is asked for", () => {
  const said: boolean[] = [];
  const turn: Turn = new Turn({
    say: () => {},
    flush: () => {},
    onWaiting: () => void said.push(turn.isWaiting),
  });
  const request = { run: () => void expect(turn.isWaiting).toBe(false), isRequest: true };
  turn.do(request);
  // It does not come, and then the line breaks.
  turn.hear({ busy: true });
  turn.lost();
  expect([turn.isWaiting, said]).toEqual([false, []]);
  turn.do({ run: () => {} });
  expect(turn.isWaiting).toBe(true);
  turn.drop();
  turn.do(request);
  turn.hear({ turn: 1 });
  expect([turn.isWaiting, said]).toEqual([false, [true, false]]);
  turn.destroy();
});
