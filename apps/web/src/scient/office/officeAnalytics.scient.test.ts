import { normalizeInheritedEvent } from "@scientfactory/analytics";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { IDLE_MS, OfficeEditing, type OfficeSend } from "./officeAnalytics";

const sent = {
  may: true,
  isBroken: false,
  events: [] as Array<{ name: string; properties: Record<string, unknown> }>,
};
const send: OfficeSend = (name, properties) => {
  if (sent.isBroken) throw new Error("analytics is broken");
  if (sent.may) sent.events.push({ name, properties });
  return sent.may;
};
const secret = "SECRET-NAME";
/** Another file in each test: the recorder remembers a problem with a file for a while. */
let folder = 0;
const editing = () => {
  const one = new OfficeEditing(
    "powerpoint",
    EnvironmentId.make("e"),
    `/${secret}${folder}`,
    `${secret}.pptx`,
    send,
  );
  one.open();
  return one;
};
const refusal = {
  step: "edit",
  result: "refused",
  reason: "linked-objects",
  action: "slide-delete",
  shown: true,
} as const;
/** As the gateway gets them. */
const received = (name?: string) =>
  sent.events
    .map((event) =>
      normalizeInheritedEvent(event.name, event.properties, {
        appVersion: "0.6.50",
        buildChannel: "stable",
      }),
    )
    .filter((event) => event !== null && (name === undefined || event.name === name))
    .map((event) => event!.properties);

beforeEach(() => {
  folder += 1;
  vi.useFakeTimers();
  Object.assign(sent, { may: true, events: [], isBroken: false });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("makes one summary of a session, counts every problem once in it and caps the events", () => {
  const deck = editing();
  vi.advanceTimersByTime(300);
  deck.ready(new Uint8Array(200_000));
  for (let key = 0; key < 5; key += 1) {
    deck.did("type", "keyboard");
    vi.advanceTimersByTime(100);
  }
  vi.advanceTimersByTime(3_000);
  deck.did("type", "keyboard");
  deck.did("slide-add", "toolbar");
  for (let time = 0; time < 5; time += 1) deck.problem(refusal);
  deck.did("slide-delete", "menu");
  deck.problem({ step: "save", result: "failed", reason: "unconfirmed", shown: true });
  deck.did("save", "keyboard");
  deck.worked("save", 40);
  // What was never offered was not tried.
  deck.problem({ ...refusal, result: "withheld", shown: false });
  deck.close();
  deck.close();
  expect(received("office.session.started")).toHaveLength(1);
  const [summary, ...more] = received("office.session.ended");
  expect(more).toEqual([]);
  expect(summary).toMatchObject({
    endedBy: "closed",
    visibleMs: 3_500,
    actions: ["type", "slide-add", "slide-delete", "save"],
    actionVia: ["keyboard", "toolbar", "menu", "keyboard"],
    actionCounts: [2, 1, 1, 1],
    editOk: 4,
    editProblems: 5,
    editRecovered: 5,
    saveOk: 1,
    saveProblems: 1,
    saveRecovered: 1,
    saveP50Ms: 40,
  });
  expect(received("office.problem").map(({ step, result }) => `${step} ${result}`)).toEqual([
    "edit refused",
    "edit refused",
    "edit refused",
    "save failed",
    "edit withheld",
  ]);
  expect(received("office.problem")[0]).toMatchObject({
    failureOwner: "scient",
    sessionRef: summary!.sessionRef,
  });
});

it("ends a session that is left alone, and begins another when they go on", () => {
  const deck = editing();
  deck.ready(new Uint8Array(1));
  deck.did("bold", "toolbar");
  vi.advanceTimersByTime(IDLE_MS + 1);
  expect(received("office.session.ended")).toMatchObject([{ endedBy: "idle", editOk: 1 }]);
  // Nothing happens, so nothing is said.
  vi.advanceTimersByTime(3 * IDLE_MS);
  expect(received("office.session.started")).toHaveLength(1);
  deck.did("bold", "toolbar");
  expect(received("office.session.started").map(({ continued }) => continued)).toEqual([
    false,
    true,
  ]);
  // The desktop app says that it quits before it closes the window.
  window.dispatchEvent(new Event("scient:quit"));
  window.dispatchEvent(new Event("pagehide"));
  deck.close();
  expect(received("office.session.ended").map(({ endedBy }) => endedBy)).toEqual(["idle", "quit"]);
});

it("ends the session at the reader with its last save, also when the editor stays hidden", () => {
  const deck = editing();
  deck.ready(new Uint8Array(1));
  deck.toReader();
  deck.show(false);
  vi.advanceTimersByTime(1_000);
  deck.worked("save", 40);
  vi.advanceTimersByTime(60_000);
  expect(received("office.session.ended")).toMatchObject([
    { endedBy: "reader", saveOk: 1, visibleMs: 0 },
  ]);
  // Back in the same editor, and at once to the reader and back.
  deck.show(true);
  deck.toReader();
  deck.show(false);
  deck.show(true);
  vi.advanceTimersByTime(60_000);
  expect(received("office.session.started").map(({ continued }) => continued)).toEqual([
    false,
    true,
  ]);
  deck.close();
  expect(received("office.session.ended").map(({ endedBy }) => endedBy)).toEqual([
    "reader",
    "closed",
  ]);
});

it("says that they gave up only soon after a problem that nothing put right", () => {
  const deck = editing();
  const leave = () => deck.gaveUp("other-program");
  deck.ready(new Uint8Array(1));
  leave();
  deck.problem(refusal);
  deck.did("slide-delete", "menu");
  leave();
  deck.problem(refusal);
  vi.advanceTimersByTime(3 * 60_000);
  leave();
  expect(received("office.gave_up")).toEqual([]);
  deck.problem(refusal);
  vi.advanceTimersByTime(5_000);
  leave();
  deck.toReader();
  deck.close();
  expect(received("office.gave_up")).toMatchObject([
    { how: "other-program", reason: "linked-objects", action: "slide-delete", afterMs: 5_000 },
  ]);
  expect(received("office.session.ended")).toMatchObject([{ endedBy: "reader" }]);
});

it("tells a failed opening from the later one that worked, outside any session", () => {
  const first = editing();
  first.failed("protected");
  first.close();
  const second = editing();
  second.ready(new Uint8Array(1));
  second.close();
  const third = editing();
  third.close();
  vi.runAllTicks();
  return vi.waitFor(() =>
    expect(received("office.opened").map((e) => [e.outcome, e.reason, e.afterFailure])).toEqual([
      ["failed", "protected", false],
      ["left", undefined, false],
      ["ready", undefined, true],
    ]),
  );
});

it("asks again when it may not send yet, and never disturbs the editor when it breaks", () => {
  sent.may = false;
  const off = editing();
  off.ready(new Uint8Array(1));
  off.did("bold", "menu");
  off.problem(refusal);
  expect(sent.events).toEqual([]);
  // The client knows by now that it may. The session still has its start.
  sent.may = true;
  off.close();
  expect(sent.events.map(({ name }) => name)).toEqual([
    "office.session.started",
    "office.session.ended",
  ]);
  Object.assign(sent, { may: true, isBroken: true });
  const broken = editing();
  expect(() => {
    broken.ready(new Uint8Array(1));
    broken.did("bold", "menu");
    broken.problem(refusal);
    broken.toReader();
    broken.close();
  }).not.toThrow();
});

it("never passes on what identifies a file", async () => {
  const deck = editing();
  deck.ready(new TextEncoder().encode(secret));
  deck.problem(refusal);
  deck.toReader();
  deck.close();
  await vi.waitFor(() => expect(received("office.opened")).not.toEqual([]));
  expect(JSON.stringify(sent.events)).not.toContain(secret);
});
