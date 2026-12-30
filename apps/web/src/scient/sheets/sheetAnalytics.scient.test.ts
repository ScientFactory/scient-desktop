import "fake-indexeddb/auto";
import { normalizeInheritedEvent } from "@scientfactory/analytics";
import type { RefusalWhy, SheetCommand } from "@scientfactory/scient-sheets";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OfficeSaveError } from "@t3tools/contracts/scientProject";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { OfficeEditing, type OfficeSend } from "../office/officeAnalytics";
import { officeRevision } from "../office/officeRevision";
import type { saveOfficeFile } from "../office/saveOfficeFile";
import { SheetAnalytics } from "./sheetAnalytics";
import { type Resolve, SheetDocument } from "./sheetDocument";

type Engine = Parameters<SheetDocument["open"]>[0];
type Save = Parameters<typeof saveOfficeFile>[0];
const secret = "SECRET-SALARY";
const at = { row: 0, col: 0 };
const box = { top: 0, left: 0, bottom: 0, right: 0 };
let events: { name: string; properties: Record<string, unknown> }[] = [];
const send: OfficeSend = (name, properties) => {
  events.push({ name, properties });
};
/** As the gateway gets them. */
const received = (name: string) =>
  events
    .map((event) =>
      normalizeInheritedEvent(event.name, event.properties, {
        appVersion: "0.6.52",
        buildChannel: "stable",
      }),
    )
    .flatMap((event) => (event?.name === name ? [event.properties] : []));

let folder = 0;
let ids = 0;
/** The file, whose first byte stands for all that is in it. */
let disk = new Uint8Array([1]);
const store = async ({ bytes, expectedRevision, mutationId }: Save) => {
  const currentRevision = await officeRevision(disk);
  if (currentRevision !== expectedRevision)
    throw new OfficeSaveError({
      message: secret,
      mutationId,
      failure: "revision_conflict",
      currentRevision,
    });
  disk = new Uint8Array(bytes);
  return { revision: await officeRevision(disk), mutationId };
};
const save = vi.fn<typeof saveOfficeFile>();

beforeEach(() => {
  events = [];
  folder += 1;
  disk = new Uint8Array([1]);
  save.mockReset().mockImplementation(store);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
});
afterEach(() => vi.unstubAllGlobals());

/** A workbook in one view, which can be opened there more than once. */
function view() {
  const environmentId = EnvironmentId.make("local");
  const file = { environmentId, cwd: `/${secret}${folder}`, relativePath: `${secret}.xlsx` };
  const office = new OfficeEditing("excel", environmentId, file.cwd, file.relativePath, () => send);
  const analytics = new SheetAnalytics(office);
  office.open();
  let stop: (() => void) | undefined;
  const answers = {
    editable: true,
    isDead: false,
    canSave: true,
    refuses: undefined as RefusalWhy | undefined,
  };
  const open = async (resolve: Resolve = "ask") => {
    stop?.();
    const original = new Uint8Array(disk).buffer;
    const can = { canUndo: true, canRedo: true };
    const refused = () =>
      answers.refuses ? [{ cell: secret, reason: secret, why: answers.refuses }] : [];
    let made = 0;
    const engine = {
      async call(method: string, input: any): Promise<any> {
        if (answers.isDead) throw new Error(secret);
        if (method === "open") return { editable: answers.editable, layout: { info: {} } };
        if (method === "left") return { sheet: 0, notes: [] };
        if (method === "resize") return { command: { kind: "size", ...input } };
        if (method === "take") return { rows: [] };
        if (method === "edit") {
          const result = answers.refuses
            ? { ok: false, refused: refused(), count: 1 }
            : { ok: true, sheet: 0, box, notes: [] };
          if (result.ok) made += 1;
          return { command: input.command, result, outcome: "done", ...can };
        }
        if (method === "save")
          return answers.canSave
            ? { ok: true, bytes: new Uint8Array([...new Uint8Array(original), made]) }
            : { ok: false, problems: [{ part: secret, what: secret }] };
        const commands = answers.refuses ? [] : input.commands;
        const left = answers.refuses
          ? input.commands.map((_: unknown, index: number) => index)
          : [];
        const carried = { ok: true, refused: refused(), commands, clashes: [], titles: [] };
        if (method === "carry") return { carried, layout: { info: {} }, ...can };
        return { ran: commands, left, refused: refused(), layout: { info: {} }, ...can };
      },
    } as unknown as Engine;
    const document = new SheetDocument(
      original,
      file,
      resolve,
      save,
      () => `id-${++ids}`,
      analytics,
    );
    stop = analytics.follow(document, original);
    const input = { bytes: original.slice(0) } as Parameters<SheetDocument["open"]>[1];
    await document.open(engine, input, new AbortController().signal);
    const painted = new Set<() => void>();
    const root = { focus: () => undefined, ownerDocument: {}, closest: () => null };
    const watch = (drawn: () => void) => {
      painted.add(drawn);
      return () => painted.delete(drawn);
    };
    document.attach({ root, sheet: 0, active: () => at, watch } as never, engine);
    for (const drawn of painted) drawn();
    return document;
  };
  return { office, analytics, open, answers };
}
const enter = (text: string, more = {}): SheetCommand => ({
  kind: "enter",
  sheet: 0,
  at,
  text,
  ...more,
});

it("sends which steps were made and why one was refused, and nothing a cell or message says", async () => {
  const { office, open, answers } = view();
  const document = await open();
  for (const command of [
    enter(secret),
    enter("7"),
    enter(`=VLOOKUP("${secret}",A:B,2)`),
    enter(secret, { item: 0 }),
    { kind: "paste", sheet: 0, at, rows: [[secret]] },
    { kind: "insert", sheet: 0, axis: "row", at: 0, count: 1 },
    { kind: "remove", sheet: 0, axis: "column", at: 0, count: 1 },
    { kind: "undo" },
  ] satisfies SheetCommand[])
    await document.run(command);
  await document.resize({ sheet: 0, axis: "column", index: 0, delta: 9 });
  await document.copying(0, box, { rows: false, columns: false }, async () => secret).whole;
  answers.refuses = "data-rule";
  await document.run(enter(secret));
  answers.refuses = undefined;
  await document.run(enter("8"));
  answers.isDead = true;
  await document.run({ kind: "clear", sheet: 0, box });
  await document.close();
  office.close();

  expect(received("office.opened")).toMatchObject([
    { app: "excel", surface: "editor", outcome: "ready" },
  ]);
  const summary = received("office.session.ended")[0]!;
  const counts = Object.fromEntries(
    (summary.actions as string[]).map((action, index) => [
      action,
      (summary.actionCounts as number[])[index],
    ]),
  );
  // Every cell counts, also those entered right after each other.
  expect(counts).toEqual({
    type: 3,
    formula: 1,
    "choose-item": 1,
    paste: 1,
    "row-insert": 1,
    "column-delete": 1,
    undo: 1,
    resize: 1,
    copy: 1,
  });
  expect(summary).toMatchObject({ editOk: 10, editProblems: 2, editRecovered: 1 });
  expect(received("office.problem")).toMatchObject([
    { step: "edit", action: "type", result: "refused", reason: "data-rule", failureOwner: "input" },
    { step: "edit", action: "clear", result: "failed", reason: "engine", failureOwner: "scient" },
  ]);
  expect(JSON.stringify(events)).not.toContain("SECRET");
});

it("counts a save once the file has it, and says why another did not get there", async () => {
  const { office, open, answers } = view();
  const document = await open();
  await document.run(enter("5"));
  answers.canSave = false;
  await document.save();
  answers.canSave = true;
  save.mockImplementationOnce(async (input) => {
    await store(input);
    throw new TypeError(secret);
  });
  await document.save();
  // The project shows the file with that save in it.
  expect(document.noticed(await officeRevision(disk))).toBe(false);
  await vi.waitFor(() => expect(document.snapshot().dirty).toBe(false));
  await document.run(enter("6"));
  await document.save();
  await document.close();
  office.close();

  expect(received("office.problem").map(({ step, reason }) => [step, reason])).toEqual([
    ["save", "check-failed"],
    ["save", "unconfirmed"],
  ]);
  expect(received("office.session.ended")).toMatchObject([
    { saveOk: 2, saveProblems: 2, saveRecovered: 2 },
  ]);
  expect(JSON.stringify(events)).not.toContain("SECRET");
});

it("counts a save once that ends after the file was opened again", async () => {
  const { office, open } = view();
  const first = await open();
  await first.run(enter("5"));
  const sent = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  save.mockImplementationOnce(async (input) => {
    sent.resolve();
    await answer.promise;
    return store(input);
  });
  const saving = first.save();
  await sent.promise;
  const closed = first.close();
  const second = await open();
  answer.resolve();
  await Promise.all([saving, closed]);
  await vi.waitFor(() => expect(second.snapshot().dirty).toBe(false));
  await second.close();
  office.close();
  expect(received("office.session.ended")).toMatchObject([{ saveOk: 1, saveProblems: 0 }]);
});

it("tells a change from elsewhere, and whether the edits got into the changed file", async () => {
  const { office, analytics, open } = view();
  let document = await open();
  await document.run(enter("5"));
  disk = new Uint8Array([2]);
  await document.save();
  expect(document.snapshot().changed).toBe(true);
  await document.close();
  document = await open("keep");
  expect(document.snapshot()).toMatchObject({ changed: false, dirty: true });
  await document.save();

  // Letting go of edits is no way to put a conflict right.
  await document.run(enter("6"));
  disk = new Uint8Array([3]);
  await document.save();
  await document.close();
  analytics.discarded();
  document = await open("discard");
  await document.close();
  office.close();

  expect(received("office.problem").map(({ step, reason }) => [step, reason])).toEqual([
    ["save", "changed"],
    ["merge", "changed"],
    ["save", "changed"],
    ["merge", "changed"],
  ]);
  // One opening and one session, however often the file was read again.
  expect(received("office.opened")).toHaveLength(1);
  expect(received("office.session.ended")).toMatchObject([
    { mergeOk: 1, mergeProblems: 2, mergeRecovered: 1, saveOk: 1, saveProblems: 2 },
  ]);
});

it("tells whether edits kept from before came back", async () => {
  const first = view();
  let document = await first.open();
  await document.run(enter("5"));
  await document.close();
  first.office.close();
  events = [];

  const second = view();
  document = await second.open();
  expect(document.snapshot().dirty).toBe(true);
  await document.close();
  second.office.close();
  expect(received("office.session.ended")).toMatchObject([{ draftOk: 1, draftProblems: 0 }]);
  events = [];

  const third = view();
  third.answers.refuses = "changed";
  document = await third.open();
  await document.close();
  third.office.close();
  expect(received("office.problem")).toMatchObject([
    { step: "draft", result: "refused", reason: "changed" },
  ]);
});

it("counts a workbook that can only be read as one that did not open for editing", async () => {
  const { office, open, answers } = view();
  answers.editable = false;
  await (await open()).close();
  office.close();
  expect(received("office.opened")).toMatchObject([
    { surface: "editor", outcome: "failed", reason: "unsupported" },
  ]);
  expect(received("office.session.started")).toEqual([]);
});

it("does not call a save failed that stopped because the file was left", async () => {
  const { office, open } = view();
  const document = await open();
  await document.run(enter("5"));
  const saving = document.save();
  const closed = document.close();
  await Promise.all([saving, closed]);
  office.close();
  expect(received("office.problem")).toEqual([]);
});
