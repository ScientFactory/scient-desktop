import "fake-indexeddb/auto";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OfficeSaveError } from "@t3tools/contracts/scientProject";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { officeRevision } from "../office/officeRevision";
import type { saveOfficeFile } from "../office/saveOfficeFile";
import { type Resolve, SheetDocument } from "./sheetDocument";

const send = vi.fn<typeof saveOfficeFile>();

type Engine = Parameters<SheetDocument["open"]>[0];
type Sent = Parameters<typeof saveOfficeFile>[0];
let ids = 0;
const newId = () => `id-${++ids}`;

/** The project file, and a workbook whose bytes are the file's first byte and the entries made in it. */
let disk: Uint8Array<ArrayBuffer>;
let name = 0;
beforeEach(() => {
  vi.stubGlobal("window", new EventTarget());
  send.mockReset();
  disk = new Uint8Array([1]);
  name++;
});

const store = async ({ bytes, expectedRevision, mutationId }: Sent) => {
  const currentRevision = await officeRevision(disk);
  if (currentRevision !== expectedRevision)
    throw new OfficeSaveError({
      message: "The file changed outside this editor.",
      mutationId,
      failure: "revision_conflict",
      currentRevision,
    });
  disk = new Uint8Array(bytes);
  return { revision: await officeRevision(disk), mutationId };
};
const refusal = (failure: OfficeSaveError["failure"], outcome?: "unchanged") => (input: Sent) =>
  Promise.reject(
    new OfficeSaveError({
      message: "refused",
      mutationId: input.mutationId,
      failure,
      ...(outcome ? { publicationOutcome: outcome } : {}),
    }),
  );

async function open(resolve: Resolve = "ask") {
  const file = {
    environmentId: EnvironmentId.make("local"),
    cwd: "/project",
    relativePath: `${name}.xlsx`,
  };
  const original = new Uint8Array(disk).buffer;
  const cells: number[] = [];
  const box = { top: 0, left: 0, bottom: 0, right: 0 };
  const enter = (text: string | undefined) => {
    if (text === undefined) return { ok: true, sheet: 0, box, notes: [] };
    if (text === "refused") return { ok: false, refused: [{ cell: "A1", reason: "no" }], count: 1 };
    cells.push(Number(text));
    return { ok: true, sheet: 0, box, notes: [] };
  };
  const can = { canUndo: true, canRedo: true };
  const engine = {
    async call(method: string, input: any): Promise<any> {
      if (method === "open") return { editable: true, layout: { info: {} } };
      if (method === "left") return { sheet: 0, notes: [] };
      if (method === "edit")
        return { command: input.command, result: enter(input.command.text), outcome: "a", ...can };
      if (method === "save") {
        const base = new Uint8Array(original)[0] ?? 0;
        return { ok: true, bytes: new Uint8Array([base, ...cells]) };
      }
      const list = method === "carry" ? input.commands.slice(input.saved) : input.commands;
      for (const command of list) enter(command.text);
      if (method === "carry")
        return {
          carried: { ok: true, refused: [], commands: list, clashes: [], titles: [] },
          layout: { info: {} },
          ...can,
        };
      return { ran: list, left: [], refused: [], layout: { info: {} }, ...can };
    },
  } as unknown as Engine;
  const document = new SheetDocument(original, file, resolve, send, newId);
  const input = { bytes: original.slice(0) } as Parameters<SheetDocument["open"]>[1];
  await document.open(engine, input, new AbortController().signal);
  const grid = {
    root: { focus: () => undefined, ownerDocument: {} },
    sheet: 0,
    active: () => ({ row: 0, col: 0 }),
  };
  document.attach(grid as never, engine);
  return document;
}
const type = (document: SheetDocument, text: string) =>
  document.run({ kind: "enter", sheet: 0, at: { row: 0, col: 0 }, text });

describe("saving a workbook", () => {
  it("has nothing to save once every edit is undone, and something when a saved one is", async () => {
    send.mockImplementation(store);
    const document = await open();
    await type(document, "5");
    expect(document.snapshot().dirty).toBe(true);
    await document.run({ kind: "undo" });
    expect(document.snapshot().dirty).toBe(false);
    await document.run({ kind: "redo" });
    expect(document.snapshot().dirty).toBe(true);
    await document.save();
    expect(document.snapshot().dirty).toBe(false);
    await document.run({ kind: "undo" });
    expect(document.snapshot().dirty).toBe(true);
    await document.close();
  });

  it("names an entry that was refused after its sheet was left", async () => {
    const document = await open();
    await document.enterLeft({ kind: "enter", sheet: 0, at: { row: 0, col: 0 }, text: "refused" });
    expect(document.snapshot().message).toMatchObject({ kind: "refused", cell: "A1 refused" });
    await document.close();
  });

  it("saves what is still being typed", async () => {
    send.mockImplementation(store);
    const document = await open();
    document.onEnterTyping(async () => (await type(document, "5"))?.ok ?? true);
    await document.save();
    expect([...disk]).toEqual([1, 5]);
    expect(document.snapshot().dirty).toBe(false);
    await document.close();
  });

  it("does not save past an entry that was refused", async () => {
    const document = await open();
    await type(document, "5");
    document.onEnterTyping(async () => (await type(document, "refused"))?.ok ?? true);
    await document.save();
    expect(send).not.toHaveBeenCalled();
    expect(document.snapshot().dirty).toBe(true);
    await document.close();
  });

  it("sends the same save again when no answer came, and then what was entered since", async () => {
    send.mockImplementationOnce(async (input) => {
      await store(input);
      throw new TypeError("connection lost");
    });
    const document = await open();
    await type(document, "5");
    await document.save();
    expect(document.snapshot()).toMatchObject({ dirty: true, message: { kind: "unconfirmed" } });

    await type(document, "6");
    // The server knows this save and answers it again.
    send.mockImplementationOnce(async (input) => ({
      revision: await officeRevision(new Uint8Array(input.bytes)),
      mutationId: input.mutationId,
    }));
    send.mockImplementation(store);
    await document.save();
    const [first, second, third] = send.mock.calls.map(([input]) => input);
    expect(second?.mutationId).toBe(first?.mutationId);
    expect(second?.bytes).toEqual(first?.bytes);
    expect(third?.mutationId).not.toBe(first?.mutationId);
    expect([...disk]).toEqual([1, 5, 6]);
    expect(document.snapshot()).toMatchObject({ dirty: false, changed: false });
    await document.close();
  });

  it("knows its own save when the server cannot say whether it arrived", async () => {
    const lost = async (input: Sent) => {
      await store(input).catch(() => undefined);
      return refusal("operation_failed")(input);
    };
    send.mockImplementationOnce(lost).mockImplementationOnce(lost).mockImplementation(store);
    const document = await open();
    await type(document, "5");
    await document.save();
    expect(document.snapshot().message?.kind).toBe("unconfirmed");
    await document.save();
    await type(document, "6");
    // Not a new request yet: the file could have been put back since.
    await document.save();
    expect(document.snapshot()).toMatchObject({ changed: true, unsure: true });
    expect([...disk]).toEqual([1, 5]);
    // The file turns out to have it.
    expect(document.noticed(await officeRevision(disk))).toBe(false);
    await vi.waitFor(() => expect(document.snapshot().changed).toBe(false));
    await document.save();
    expect(document.snapshot()).toMatchObject({ dirty: false, changed: false });
    expect([...disk]).toEqual([1, 5, 6]);
    await document.close();
  });

  it("keeps the edits and names the way out when the file needs recovery", async () => {
    send.mockImplementationOnce(refusal("recovery_required")).mockImplementation(store);
    const document = await open();
    await type(document, "5");
    await document.save();
    expect(document.snapshot()).toMatchObject({
      dirty: true,
      changed: false,
      message: { kind: "recovery" },
    });
    await document.save();
    expect([...disk]).toEqual([1, 5]);
    await document.close();
  });

  it("never writes over a changed file, and carries the edits to it when asked", async () => {
    send.mockImplementation(store);
    const document = await open();
    await type(document, "5");
    disk = new Uint8Array([9]);
    await document.save();
    expect([...disk]).toEqual([9]);
    expect(document.snapshot()).toMatchObject({ dirty: true, changed: true, message: undefined });
    await document.close();

    const asked = await open();
    expect(asked.snapshot()).toMatchObject({ changed: true, editable: false });
    await asked.close();
    const kept = await open("keep");
    await kept.save();
    expect([...disk]).toEqual([9, 5]);
    await kept.close();
  });

  it("keeps what was typed while rows were on their way, also when the file is closed then", async () => {
    send.mockImplementation(store);
    const document = await open();
    void document.run({ kind: "insert", sheet: 0, axis: "row", at: 0, count: 1 });
    const steps = ["7", "8"].map((text) => ({ text, down: 1, across: 0 }));
    document.goingBack({ ...document.comingBack!, steps });
    await document.close();
    const again = await open();
    await again.save();
    expect([...disk]).toEqual([1, 7, 8]);
    await again.close();
  });

  it("has unsaved edits again after closing, and not those of a save that arrived", async () => {
    send.mockImplementationOnce(async (input) => {
      await store(input);
      throw new TypeError("connection lost");
    });
    const document = await open();
    await type(document, "5");
    await document.close();
    const again = await open();
    expect(again.snapshot().dirty).toBe(true);
    await again.save();
    await again.close();
    const last = await open();
    expect(last.snapshot()).toMatchObject({ dirty: false, changed: false });
    await last.close();
  });
});
