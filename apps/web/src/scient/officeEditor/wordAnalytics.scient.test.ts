import type { WordView } from "@scientfactory/scient-office/session";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { delayAt } from "../office/typingDelay";
import { WordAnalytics, wordAction } from "./wordAnalytics";

it("groups the engine's commands and ignores those that change only the view", () => {
  const act = (type: string, mark?: string) => wordAction({ type, ...(mark && { mark }) });
  expect([
    act("toggleMark", "bold"),
    act("toggleMark", "a mark named after someone"),
    act("setParagraphStyle"),
    act("setParagraphFormat"),
    act("setTableBorders"),
    act("insertTable"),
    act("resolveAllReviewChanges"),
    act("somethingNew"),
    act("toggleReviewPane"),
    act("setEditingMode"),
  ]).toEqual([
    "bold",
    "other",
    "style",
    "paragraph",
    "table-change",
    "table-insert",
    "tracked-decide-all",
    "other",
    undefined,
    undefined,
  ]);
});

it("ranks slow frames among all keys, with those the browser left out as the fastest", () => {
  const slow = new Map([
    [24, 3],
    [120, 1],
  ]);
  expect([0.5, 0.95, 1].map((share) => delayAt(share, 20, slow))).toEqual([16, 24, 120]);
  expect(delayAt(0.5, 4, slow)).toBe(24);
  expect(delayAt(0.95, 3, new Map())).toBe(16);
});

it("counts a refused command, a refused key and each trouble with the file once, by its reason", async () => {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  const root = Object.assign(new EventTarget(), { ownerDocument: document, contains: () => false });
  const events: Array<{ name: string; properties: Record<string, unknown> }> = [];
  const consent = () => (name: string, properties: Record<string, unknown>) =>
    void events.push({ name, properties });
  const word = new WordAnalytics(EnvironmentId.make("e"), "/project", "a.docx", consent);
  word.ready(new Uint8Array(1), root as unknown as Element);
  // Told in the middle of the command, which then says that it was not done.
  word.onBlocked({ why: "SECRET", isStale: true });
  word.onAct({ type: "addComment", isDone: false, code: "unsupported" });
  await Promise.resolve();
  word.onBlocked({ why: "SECRET", kind: "other-suggestion" });
  await Promise.resolve();
  word.onAct({ type: "deleteRow", isDone: false, code: "locked" });
  const view: WordView = {
    version: null,
    opened: {} as never,
    status: { saved: true, notAdded: 0 },
    drafts: [],
    isWaiting: false,
    isKept: true,
    refused: null,
    hasUnread: false,
    problem: null,
  };
  const behind = { saved: false, notAdded: 0 };
  const moved = { ...behind, saveProblem: "SECRET is gone", problem: "moved" };
  // An agent's edit, or one in another window: not a save of this session.
  for (const status of [view.status, behind, moved, view.status]) word.see({ ...view, status });
  word.onEdit();
  for (const status of [
    view.status,
    behind,
    moved,
    { ...moved },
    { saved: true, notAdded: 0, saveMs: 12 },
    { saved: true, notAdded: 2 },
  ])
    word.see({ ...view, status });
  word.close();
  const told = events.flatMap(({ name, properties: p }) =>
    name === "office.problem" ? [[p.step, p.reason, p.action, p.shown]] : [],
  );
  expect(told).toEqual([
    ["edit", "stale", "comment", true],
    ["edit", "other-suggestion", undefined, true],
    ["edit", "locked", "row-delete", false],
    ["save", "moved", undefined, true],
    ["merge", "changed", undefined, true],
  ]);
  expect(events.at(-1)?.properties).toMatchObject({
    editProblems: 3,
    saveOk: 1,
    saveProblems: 1,
    saveRecovered: 1,
    saveMaxMs: 12,
    mergeProblems: 1,
  });
  expect(JSON.stringify(events)).not.toContain("SECRET");
  vi.unstubAllGlobals();
});

it("counts a file that does not open once, and once more when a later try works", async () => {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  const opened: unknown[] = [];
  const send = (name: string, properties: Record<string, unknown>) => {
    if (name === "office.opened") opened.push([properties.outcome, properties.afterFailure]);
  };
  const open = () => new WordAnalytics(EnvironmentId.make("e"), "/project", "b.docx", () => send);
  const view = { opened: null, problem: null } as WordView;
  const failed = { ...view, problem: "SECRET cannot be read" } as WordView;
  const given = open();
  given.see(view);
  given.see(failed);
  given.see({ ...failed });
  given.close();
  expect(opened).toEqual([["failed", false]]);
  const back = open();
  back.see(failed);
  back.see({ ...view, opened: {} as never, isKept: true, status: null } as WordView);
  const root = Object.assign(new EventTarget(), { ownerDocument: document });
  back.ready(new Uint8Array(1), root as unknown as Element);
  back.close();
  await vi.waitFor(() => expect(opened).toHaveLength(3));
  expect(opened.slice(1)).toEqual([
    ["failed", true],
    ["ready", true],
  ]);
  vi.unstubAllGlobals();
});
