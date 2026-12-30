// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import "fake-indexeddb/auto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, toTsv } from "@betteroffice/xlsx";
import { type CellBox, parseBox, parseCell, type SheetCommand } from "@scientfactory/scient-sheets";
import { makeWorkbook, numberCell, textCell } from "@scientfactory/scient-sheets/testing";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OfficeSaveError } from "@t3tools/contracts/scientProject";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { mSource } from "gt-react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Transfer } from "~/components/files/office/worker-rpc";

import { officeRevision } from "../office/officeRevision";
import type { saveOfficeFile } from "../office/saveOfficeFile";
import { type Resolve, SheetDocument } from "./sheetDocument";
import { sheetDrafts } from "./sheetDrafts";
import { openForEditing, sheetEditing } from "./sheetEditWorker";
import { sheetMessage } from "./sheetMessages";

/**
 * The document, the worker's methods and the engine together, on real workbook files: what the file in the project
 * holds after saving is read from its XML.
 */
beforeAll(async () => {
  const entry = NodeModule.createRequire(import.meta.url).resolve("@betteroffice/xlsx");
  await initWasm(
    NodeFS.readFileSync(NodePath.join(NodePath.dirname(entry), "generated/xlsx_wasm_bg.wasm")),
  );
});

type Engine = Parameters<SheetDocument["open"]>[0];
type Sent = Parameters<typeof saveOfficeFile>[0];
let ids = 0;
const newId = () => `id-${++ids}`;

let disk: Uint8Array<ArrayBuffer>;
/** The engine runs in the test itself, so a busy computer can hold everything up for seconds. */
const until = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });

const newWindow = () =>
  Object.assign(new EventTarget(), { desktopBridge: { getSystemLocale: () => "en-US" } });
let name = 0;
beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal("window", newWindow());
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (item: string) => items.get(item) ?? null,
    setItem: (item: string, value: string) => void items.set(item, value),
    removeItem: (item: string) => void items.delete(item),
  });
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

/** The worker, with everything that goes in and out copied as it is between threads. */
function worker(): Engine {
  let session: ReturnType<typeof openForEditing> | undefined;
  const layout = () => ({ info: session?.workbook.sheetInfo() }) as never;
  const methods = sheetEditing(() => ({ session, redrawn: layout }));
  return {
    async call(method: string, given: unknown): Promise<unknown> {
      const input = structuredClone(given) as any;
      if (method === "open") {
        session = openForEditing(input.edit);
        return { editable: true, layout: layout() };
      }
      if (method === "copy") {
        const { top, left, bottom, right } = input.range;
        const read = session!.workbook.readCells({
          ranges: [
            {
              sheetId: session!.workbook.sheetInfo().sheetIds[input.sheet]!,
              range: {
                kind: "rowCol",
                start: { row: top, col: left },
                end: { row: bottom, col: right },
              },
            },
          ],
        });
        return read.ok
          ? toTsv(
              read.ranges[0]!.cells.map((row) =>
                row.map((cell) => ({ input: cell.displayText, isFormula: false })),
              ),
            )
          : undefined;
      }
      const result = (methods as any)[method](input);
      return structuredClone(result instanceof Transfer ? result.value : result);
    },
  } as unknown as Engine;
}

function make(
  resolve: Resolve = "ask",
  save: typeof saveOfficeFile = store,
  Document = SheetDocument,
) {
  const file = {
    environmentId: EnvironmentId.make("local"),
    cwd: "/project",
    relativePath: `${name}.xlsx`,
  };
  return new Document(new Uint8Array(disk).buffer, file, resolve, save, newId);
}
/** Shows it in a new worker, as is also done with one that was closed. */
async function show(document: SheetDocument, signal = new AbortController().signal) {
  const input = { bytes: document["original"].slice(0) } as Parameters<SheetDocument["open"]>[1];
  await document.open(worker(), input, signal);
  return document;
}
const open = (...how: Parameters<typeof make>) => show(make(...how));

const at = (cell: string) => parseCell(cell) ?? { row: 0, col: 0 };
const box = (cells: string): CellBox => parseBox(cells) ?? { top: 0, left: 0, bottom: 0, right: 0 };
const enter = (cell: string, text: string, sheet = 0): SheetCommand => ({
  kind: "enter",
  sheet,
  at: at(cell),
  text,
});
const undo: SheetCommand = { kind: "undo" };
async function run(document: SheetDocument, ...commands: readonly SheetCommand[]) {
  for (const command of commands) expect(await document.run(command)).toMatchObject({ ok: true });
}

/** A cell as the XML of a workbook file has it. */
function cell(place: string, sheet = 1, bytes: Uint8Array = disk): string {
  const xml = strFromU8(unzipSync(bytes)[`xl/worksheets/sheet${sheet}.xml`] ?? new Uint8Array());
  return new RegExp(`<c r="${place}"[^>]*?(?:/>|>.*?</c>)`).exec(xml)?.[0] ?? "";
}
/** A cell's style in the file's XML. */
function style(place: string, sheet = 1): string {
  const styles = strFromU8(unzipSync(disk)["xl/styles.xml"] ?? new Uint8Array());
  const index = Number(/ s="(\d+)"/.exec(cell(place, sheet))?.[1] ?? 0);
  const list = /<cellXfs[^>]*>(.*)<\/cellXfs>/s.exec(styles)?.[1] ?? "";
  return list.match(/<xf .*?(?:\/>|<\/xf>)/gs)?.[index] ?? "";
}
/** The number format of a cell of the file. */
function format(place: string, sheet = 1): string {
  const styles = strFromU8(unzipSync(disk)["xl/styles.xml"] ?? new Uint8Array());
  const id = /numFmtId="(\d+)"/.exec(style(place, sheet))?.[1] ?? "";
  return new RegExp(`numFmtId="${id}" formatCode="([^"]*)"`).exec(styles)?.[1] ?? id;
}

const sheetOf = (rows: readonly (readonly string[])[], after = "") =>
  `<sheetData>${rows
    .map((cells, row) => `<row r="${row + 1}">${cells.join("")}</row>`)
    .join("")}</sheetData>${after}`;
/** Subjects in the given order, a row each below the headings. */
const subjects = (...rows: readonly (readonly [id: string, state: string, mass: number])[]) =>
  sheetOf([
    [textCell("A1", "ID"), textCell("B1", "State"), textCell("C1", "Mass")],
    ...rows.map(([id, state, mass], index) => [
      textCell(`A${index + 2}`, id),
      textCell(`B${index + 2}`, state),
      numberCell(`C${index + 2}`, mass),
    ]),
  ]);
const one = ["S1", "yes", 10] as const;
const two = ["S2", "yes", 20] as const;
const three = ["S3", "yes", 30] as const;

/** Makes edits, closes without saving, and changes the file from outside. */
async function leave(commands: readonly SheetCommand[], outside: Uint8Array) {
  const document = await open();
  await run(document, ...commands);
  await document.close();
  disk = new Uint8Array(outside);
}
/** Presses Keep and then Save, as far as they are there to press. */
async function keep() {
  const document = await open("keep");
  const state = document.snapshot();
  await document.save();
  await document.close();
  return state;
}
/** Keep has to say that these edits have no sure place, touch nothing, and keep both versions within reach. */
async function unplaced(
  cells: readonly string[],
  mine: readonly [place: string, xml: string][],
  changed?: readonly string[],
) {
  const outside = disk;
  const state = await keep();
  expect(disk).toEqual(outside);
  expect(state).toMatchObject({
    changed: true,
    editable: false,
    message: { kind: "unplaced", cells, ...(changed && { changed }) },
  });
  const again = await open();
  expect(again.snapshot()).toMatchObject({ changed: true, editable: false });
  const copy = await again.mine();
  for (const [place, xml] of mine) expect(cell(place, 1, copy)).toContain(xml);
  await again.close();
}

describe("a draft kept from an earlier window", () => {
  it("is not touched by the late answer to a save from before it", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: sheetOf([[numberCell("A1", 1)]]) }));
    let answer = () => {};
    const waits = new Promise<void>((resolve) => (answer = resolve));
    const first = await open("ask", async (input) => {
      const saved = await store(input);
      await waits;
      return saved;
    });
    await run(first, enter("A1", "5"));
    const saving = first.save();
    await until(() => expect(cell("A1")).toContain("<v>5</v>"));
    await first.close();

    const second = await open();
    await run(second, enter("A1", "6"));
    answer();
    await saving;
    await second.close();

    const third = await open();
    expect(third.snapshot().dirty).toBe(true);
    await third.save();
    expect(cell("A1")).toContain("<v>6</v>");
    await third.close();
  });

  it("is not removed by the clean-up of an earlier window", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: sheetOf([[numberCell("A1", 1)]]) }));
    const first = await open();
    await run(first, enter("A1", "5"), undo);
    await first["keeping"];
    // Another browser without locks between windows lets both edit.
    vi.stubGlobal("navigator", { language: "en-US" });
    const second = await open();
    await run(second, enter("A1", "6"));
    await run(first, enter("A1", "7"), undo);
    await first.close();
    await second.close();
    vi.unstubAllGlobals();
    vi.stubGlobal("window", newWindow());
    const third = await open();
    await third.save();
    expect(cell("A1")).toContain("<v>6</v>");
    await third.close();
  });

  it("survives resizing a column before the decision", async () => {
    const book = (b: number) =>
      new Uint8Array(
        makeWorkbook({
          Data: sheetOf([
            [numberCell("A1", 1), textCell("C1", "S1")],
            [numberCell("B2", b), textCell("C2", "S2")],
          ]),
        }),
      );
    disk = book(2);
    await leave([enter("A1", "5")], book(3));
    const asked = await open();
    asked.sized({ kind: "size", sheet: 0, axis: "column", index: 0, size: 30 });
    expect(asked.snapshot().editable).toBe(false);
    await asked.close();
    await keep();
    expect(cell("A1")).toContain("<v>5</v>");
    expect(cell("B2")).toContain("<v>3</v>");
  });

  it("knows an undo of something already saved, also after the file changed", async () => {
    const book = (a: number, b: number) =>
      new Uint8Array(
        makeWorkbook({
          Data: sheetOf([
            [numberCell("A1", a), textCell("C1", "S1")],
            [numberCell("B2", b), textCell("C2", "S2")],
          ]),
        }),
      );
    disk = book(1, 2);
    const document = await open();
    await run(document, enter("A1", "5"));
    await document.save();
    expect(cell("A1")).toContain("<v>5</v>");
    await run(document, undo);
    await document.close();
    disk = book(5, 3);
    const asked = await open();
    expect(asked.snapshot()).toMatchObject({ changed: true, editable: false });
    await asked.close();
    await keep();
    expect(cell("A1")).toContain("<v>1</v>");
    expect(cell("B2")).toContain("<v>3</v>");
  });
});

describe("a save whose answer was lost", () => {
  const book = (a: number) =>
    new Uint8Array(makeWorkbook({ Data: sheetOf([[numberCell("A1", a), textCell("B1", "S1")]]) }));

  it("is not sent over an original that someone put back", async () => {
    disk = book(1);
    const original = disk;
    const save = vi.fn<typeof saveOfficeFile>();
    save.mockImplementationOnce(async (input) => {
      await store(input);
      throw new TypeError("connection lost");
    });
    const document = await open("ask", save);
    await run(document, enter("A1", "5"));
    await document.save();
    expect(cell("A1")).toContain("<v>5</v>");
    expect(document.snapshot().message?.kind).toBe("unconfirmed");

    disk = original;
    // The server finds that the file does not hold these bytes, though its revision is the expected one.
    save.mockImplementationOnce(({ mutationId, expectedRevision }) =>
      Promise.reject(
        new OfficeSaveError({
          message: "The file changed outside this editor.",
          mutationId,
          failure: "revision_conflict",
          currentRevision: expectedRevision,
        }),
      ),
    );
    save.mockImplementation(store);
    await document.save();
    expect(document.snapshot()).toMatchObject({ dirty: true, changed: true });
    await document.save();
    await run(document, enter("A2", "6"));
    await document.save();
    expect(save).toHaveBeenCalledTimes(2);
    expect(disk).toBe(original);
    await document.close();

    // Someone who then asks to keep the edits has all of them, on the original.
    await keep();
    expect(cell("A1")).toContain("<v>5</v>");
    expect(cell("A2")).toContain("<v>6</v>");
  });

  it("stays in conflict with a restored original also after the file was opened again", async () => {
    disk = book(1);
    const original = disk;
    const save = vi.fn<typeof saveOfficeFile>();
    save.mockImplementationOnce(async (input) => {
      await store(input);
      throw new TypeError("connection lost");
    });
    save.mockImplementationOnce(({ mutationId, expectedRevision }) =>
      Promise.reject(
        new OfficeSaveError({
          message: "The file changed outside this editor.",
          mutationId,
          failure: "revision_conflict",
          currentRevision: expectedRevision,
        }),
      ),
    );
    const document = await open("ask", save);
    await run(document, enter("A1", "5"));
    await document.save();
    disk = original;
    await document.save();
    expect(document.snapshot()).toMatchObject({ dirty: true, changed: true });
    await document.close();

    for (const _ of [1, 2]) {
      const again = await open();
      expect(again.snapshot()).toMatchObject({ changed: true, editable: false });
      expect(await again.run(enter("A2", "6"))).toBeUndefined();
      await again.save();
      expect(disk).toBe(original);
      await again.close();
    }
    await keep();
    expect(cell("A1")).toContain("<v>5</v>");
  });

  it("asks again after a change from outside that was seen and then taken back", async () => {
    disk = book(1);
    const original = disk;
    const document = await open();
    await run(document, enter("A1", "5"));
    document.noticed(await officeRevision(book(2)));
    await document.close();
    const again = await open();
    expect(again.snapshot()).toMatchObject({ changed: true, editable: false });
    await again.save();
    expect(disk).toBe(original);
    await again.close();
    await (await open("discard")).close();
    const last = await open();
    expect(last.snapshot()).toMatchObject({ changed: false, dirty: false, editable: true });
    await last.close();
  });

  it.each([false, true])(
    "is no longer called unconfirmed once the file is seen to have it, edited since: %s",
    async (more) => {
      disk = book(1);
      const document = await open("ask", async (input) => {
        await store(input);
        throw new TypeError("connection lost");
      });
      await run(document, enter("A1", "5"));
      await document.save();
      expect(document.snapshot().message?.kind).toBe("unconfirmed");
      if (more) await run(document, enter("A2", "6"));
      expect(document.noticed(await officeRevision(disk))).toBe(false);
      await until(() =>
        expect(document.snapshot()).toMatchObject({ dirty: more, message: undefined }),
      );
      await document.close();
    },
  );

  it("can be sent again after Keep when the file was opened again and nothing else is known", async () => {
    disk = book(1);
    const document = await open("ask", () => Promise.reject(new TypeError("connection lost")));
    await run(document, enter("A1", "5"));
    await document.save();
    await document.close();
    const asked = await open();
    expect(asked.snapshot()).toMatchObject({ changed: true, unsure: true });
    await asked.close();
    const again = await open("keep");
    expect(again.snapshot()).toMatchObject({ changed: false, dirty: true, editable: true });
    await run(again, enter("A2", "6"));
    await again.save();
    expect(cell("A1")).toContain("<v>5</v>");
    expect(cell("A2")).toContain("<v>6</v>");
    await again.close();
  });

  it("is not counted as an edit again when the file changes after it was recognised", async () => {
    const table = (mass: number) =>
      new Uint8Array(makeWorkbook({ Data: subjects(["S1", "yes", mass], two) }));
    disk = table(10);
    const document = await open("ask", async (input) => {
      await store(input);
      throw new TypeError("connection lost");
    });
    await run(document, enter("C2", "11"));
    await document.save();
    await run(document, enter("C3", "21"));
    await document.close();
    // Opened again, the file turns out to have the first edit. Then someone else changes that cell.
    await (await open()).close();
    disk = table(77);
    await keep();
    expect(cell("C2")).toContain("<v>77</v>");
    expect(cell("C3")).toContain("<v>21</v>");
  });

  it("is known when it arrives after the file was opened again", async () => {
    disk = book(1);
    let [left, arrive] = [() => {}, () => {}];
    const sent = new Promise<void>((resolve) => (left = resolve));
    const waits = new Promise<void>((resolve) => (arrive = resolve));
    const first = await open("ask", async (input) => {
      left();
      await waits;
      return store(input);
    });
    await run(first, enter("A1", "5"));
    const saving = first.save();
    await sent;
    await first.close();
    const second = await open();
    expect(second.snapshot().dirty).toBe(true);
    await run(second, enter("A2", "6"));
    arrive();
    await saving;
    expect(cell("A1")).toContain("<v>5</v>");
    await second.save();
    expect(second.snapshot()).toMatchObject({ dirty: false, changed: false });
    expect(cell("A1")).toContain("<v>5</v>");
    expect(cell("A2")).toContain("<v>6</v>");
    await second.close();
  });
});

describe("keeping edits when the file changed", () => {
  const start = subjects(one, two, three);

  it("puts them in their cells, and leaves every change from outside", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: start }));
    await leave(
      [enter("B3", "no"), enter("A5", "S4"), enter("C2", "11")],
      makeWorkbook({ Data: subjects(["S1", "yes", 12], two, ["S3", "no", 31]) }),
    );
    const state = await keep();
    expect(state).toMatchObject({ dirty: true, message: { kind: "clashes", cells: ["Data!C2"] } });
    expect(cell("B3")).toContain(">no<");
    expect(cell("A5")).toContain(">S4<");
    expect(cell("C2")).toContain("<v>11</v>");
    expect(cell("C3")).toContain("<v>20</v>");
    expect(cell("B4")).toContain(">no<");
    expect(cell("C4")).toContain("<v>31</v>");
  });

  it("can be undone, which shows the file's own version again", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: start }));
    const outside = makeWorkbook({ Data: subjects(["S1", "yes", 12], two, three) });
    await leave([enter("C2", "11")], outside);
    const document = await open("keep");
    await run(document, undo);
    expect(document.snapshot()).toMatchObject({ dirty: false, canUndo: false, canRedo: true });
    await document.close();
    expect(disk).toEqual(new Uint8Array(outside));
  });

  const pair = (a: string, b: string, ids: readonly number[]) =>
    makeWorkbook(
      {
        [a]: sheetOf([[numberCell("A1", 1), textCell("B1", a)]]),
        [b]: sheetOf([[numberCell("A1", 1), textCell("B1", b)]]),
      },
      { ids },
    );
  const alike = (a: string, b: string, ids: readonly number[]) =>
    makeWorkbook(
      { [a]: sheetOf([[numberCell("A1", 1)]]), [b]: sheetOf([[numberCell("A1", 1)]]) },
      { ids },
    );

  it("follows a sheet whose tab moved", async () => {
    disk = new Uint8Array(alike("Patients", "Controls", [1, 2]));
    await leave([enter("A1", "7")], alike("Controls", "Patients", [2, 1]));
    await keep();
    expect(cell("A1", 1)).toContain("<v>1</v>");
    expect(cell("A1", 2)).toContain("<v>7</v>");
  });

  it("follows a moved tab also when another program numbered the sheets again", async () => {
    disk = new Uint8Array(pair("Patients", "Controls", [1, 2]));
    await leave([enter("A1", "7")], pair("Controls", "Patients", [1, 2]));
    await keep();
    expect(cell("A1", 1)).toContain("<v>1</v>");
    expect(cell("A1", 2)).toContain("<v>7</v>");
  });

  it("follows a sheet that got another name", async () => {
    disk = new Uint8Array(alike("Patients", "Controls", [1, 2]));
    await leave([enter("A1", "7")], alike("Controls", "Subjects", [2, 1]));
    await keep();
    expect(cell("A1", 1)).toContain("<v>1</v>");
    expect(cell("A1", 2)).toContain("<v>7</v>");
  });

  it("does not guess between sheets that look the same", async () => {
    disk = new Uint8Array(alike("Patients", "Controls", [1, 2]));
    await leave([enter("A1", "7")], alike("Controls", "Patients", [1, 2]));
    await unplaced(["Patients!A1"], [["A1", "<v>7</v>"]]);
  });

  it("does not put them on another sheet when theirs is gone", async () => {
    disk = new Uint8Array(alike("Patients", "Controls", [1, 2]));
    await leave(
      [enter("A1", "7")],
      makeWorkbook({ Controls: sheetOf([[numberCell("A1", 1)]]) }, { ids: [1] }),
    );
    await unplaced(["Patients!A1"], [["A1", "<v>7</v>"]]);
  });

  it("does not put them in another row after sorting, though the cell itself looks the same", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: start }));
    await leave([enter("B2", "no")], makeWorkbook({ Data: subjects(three, two, one) }));
    await unplaced(["Data!B2"], [["B2", ">no<"]]);
  });

  it("does not put them in another row after rows were inserted or removed", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: start }));
    await leave([enter("B3", "no")], makeWorkbook({ Data: subjects(["S0", "yes", 5], one, two) }));
    await unplaced(["Data!B3"], [["B3", ">no<"]]);
    name++;
    disk = new Uint8Array(makeWorkbook({ Data: start }));
    await leave([enter("A5", "S4")], makeWorkbook({ Data: subjects(two, three) }));
    await unplaced(["Data!A5"], [["A5", ">S4<"]]);
  });

  it("does not trust a row that changed and holds nothing of its own", async () => {
    // Sorted, with another number in every row: no row is where it was, and none is found elsewhere.
    disk = new Uint8Array(makeWorkbook({ Data: start }));
    await leave(
      [enter("A2", "S9")],
      makeWorkbook({ Data: subjects(["S1", "yes", 31], ["S5", "yes", 21], ["S6", "yes", 11]) }),
    );
    await unplaced(["Data!A2"], [["A2", ">S9<"]]);
  });

  /** A row each: where it stands, whom it is about, what was measured. */
  const samples = (...rows: readonly (readonly [number, string, number | undefined, string?])[]) =>
    makeWorkbook({
      Data: sheetOf([
        ["Position", "Sample ID", "Result", "Note"].map((name, at) =>
          textCell(`${"ABCD"[at]}1`, name),
        ),
        ...rows.map(([position, id, result, note], index) => [
          numberCell(`A${index + 2}`, position),
          textCell(`B${index + 2}`, id),
          ...(result === undefined ? [] : [numberCell(`C${index + 2}`, result)]),
          ...(note === undefined ? [] : [textCell(`D${index + 2}`, note)]),
        ]),
      ]),
    });
  const measured = samples([1, "S1", 10], [2, "S2", 10]);

  it.each([
    ["some columns were sorted", samples([1, "S2", 10], [2, "S1", 10])],
    ["some columns were sorted and measured again", samples([1, "S2", 15], [2, "S1", 16])],
    ["another sample took the place", samples([1, "S3", 10], [2, "S2", 10])],
    ["the sample got another place", samples([3, "S1", 10], [2, "S2", 10])],
    ["whole rows were sorted", samples([2, "S2", 10], [1, "S1", 10])],
  ])("does not put a result in a row that may be another's: %s", async (_, outside) => {
    disk = new Uint8Array(measured);
    await leave([enter("C2", "99")], outside);
    await unplaced(["Data!C2"], [["C2", "<v>99</v>"]]);
  });

  it("does not take a result that was sorted away for one that was measured again", async () => {
    disk = new Uint8Array(samples([1, "S1", 10], [2, "S1", 12]));
    await leave([enter("C2", "99")], samples([1, "S1", 12], [2, "S1", 10]));
    await unplaced(["Data!C2"], [["C2", "<v>99</v>"]]);
  });

  it("does not trust any row of a sheet in which some columns were sorted", async () => {
    disk = new Uint8Array(samples([1, "S1", 10], [2, "S2", 20], [3, "S3", 30]));
    await leave([enter("C2", "99")], samples([1, "S1", 10], [2, "S3", 20], [3, "S2", 30]));
    await unplaced(["Data!C2"], [["C2", "<v>99</v>"]]);
  });

  it.each([
    ["another row changed", samples([1, "S1", 10], [2, "S9", 12]), "C3", "<v>12</v>"],
    ["a row was added", samples([1, "S1", 10], [2, "S2", 10], [3, "S3", 7]), "B4", ">S3<"],
    ["a note was added next to it", samples([1, "S1", 10, "ok"], [2, "S2", 10]), "D2", ">ok<"],
  ])("puts a result in its row when %s", async (_, outside, place, xml) => {
    disk = new Uint8Array(measured);
    await leave([enter("C2", "99")], outside);
    const state = await keep();
    expect(state.message).toBeUndefined();
    expect(cell("C2")).toContain("<v>99</v>");
    expect(cell("B2")).toContain(">S1<");
    expect(cell(place)).toContain(xml);
  });

  it("does not trust a name that stands once above its rows, or is looked up, when it changed", async () => {
    const group = (name: string) =>
      makeWorkbook({
        Data: sheetOf([
          [textCell("A1", "ID"), textCell("B1", "When"), textCell("C1", "Mass")],
          [textCell("A2", name), textCell("B2", "before"), numberCell("C2", 10)],
          [textCell("B3", "after"), numberCell("C3", 12)],
        ]),
      });
    disk = new Uint8Array(group("S1"));
    await leave([enter("C3", "99")], group("S3"));
    await unplaced(["Data!C3"], [["C3", "<v>99</v>"]]);

    name++;
    const looked = (id: string, total: number) =>
      makeWorkbook({
        Data: sheetOf([
          [
            `<c r="A1" t="str"><f>IDs!A1</f><v>${id}</v></c>`,
            numberCell("B1", 10),
            `<c r="C1"><f>10/SUM(IDs!B1:B1)</f><v>${10 / total}</v></c>`,
          ],
        ]),
        IDs: sheetOf([[textCell("A1", id), numberCell("B1", total)]]),
      });
    disk = new Uint8Array(looked("S1", 20));
    await leave([enter("B1", "99")], looked("S2", 20));
    await unplaced(["Data!B1"], [["B1", "<v>99</v>"]]);

    // A share of a total changes with every other row, and names nothing.
    name++;
    disk = new Uint8Array(looked("S1", 20));
    await leave([enter("B1", "99")], looked("S1", 40));
    await keep();
    expect(cell("B1")).toContain("<v>99</v>");
    expect(cell("B1", 2)).toContain("<v>40</v>");
  });

  type Changes = { readonly [place: string]: string | number | undefined };
  const bookOf = (
    given: ReadonlyMap<string, string | number>,
    change: Changes,
    merges: readonly string[] = [],
  ) => {
    const cells = new Map(given);
    for (const [place, value] of Object.entries(change))
      if (value === undefined) cells.delete(place);
      else cells.set(place, value);
    const rows: string[][] = [];
    for (const [place, value] of [...cells].toSorted(([a], [b]) => a.localeCompare(b)))
      (rows[at(place).row] ??= []).push(
        typeof value === "number" ? numberCell(place, value) : textCell(place, value),
      );
    const merged = merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("");
    return makeWorkbook({
      Data: sheetOf(
        Array.from(rows, (row) => row ?? []),
        merged && `<mergeCells count="${merges.length}">${merged}</mergeCells>`,
      ),
    });
  };
  /** Two tables under each other, each with a unit under the name of what was measured. */
  const tables = (change: Changes = {}, { from = 1, gap = 1, year = false } = {}) => {
    const cells = new Map<string, string | number>();
    const table = (top: number, name: string) => {
      for (const [col, value] of [
        ["A", "Sample ID"],
        ["B", name],
        ["C", "State"],
      ] as const)
        cells.set(`${col}${top}`, value);
      if (year) cells.set(`D${top}`, 2026);
      cells.set(`A${top + 1}`, "code").set(`B${top + 1}`, "mg");
      for (const [index, id] of ["S1", "S2", "S3"].entries())
        cells
          .set(`A${top + 2 + index}`, id)
          .set(`B${top + 2 + index}`, 10 + index)
          .set(`C${top + 2 + index}`, "ok");
    };
    table(from, "Mass");
    table(from + 5 + gap, "Dose");
    return bookOf(cells, change);
  };

  it.each([
    ["at the top of the sheet", {}, "B3", "B2"],
    ["with a year beside its headings", { year: true }, "B3", "B2"],
    ["that starts at row 6", { from: 6 }, "B8", "B7"],
    ["that starts at row 6, with a year", { from: 6, year: true }, "B8", "B7"],
    ["far down the sheet", { from: 900 }, "B902", "B901"],
    ["below another table", {}, "B9", "B8"],
    ["below another table, with a year", { year: true }, "B10", "B8"],
    ["right below another table", { gap: 0, year: true }, "B9", "B7"],
  ] as const)(
    "does not put a number under another unit, in a table %s",
    async (_, where, place, unit) => {
      disk = new Uint8Array(tables({}, where));
      await leave([enter(place, "99")], tables({ [unit]: "g" }, where));
      await unplaced([`Data!${place}`], [[place, "<v>99</v>"]], [`Data!${unit}`]);
    },
  );

  it.each([
    ["the name of what was measured", "B3", "B1", "Volume"],
    ["the heading of a column of words", "C4", "C1", "Condition"],
    ["the second heading of a column of words", "A4", "A2", "number"],
    ["a unit that was added", "B4", "B2", undefined],
    ["the year it is about", "D3", "D1", 2027],
  ] as const)("does not trust a column when the file changed %s", async (_, place, head, value) => {
    const [was, is] = value === undefined ? [{ [head]: undefined }, {}] : [{}, { [head]: value }];
    disk = new Uint8Array(tables(was, { year: true }));
    await leave([enter(place, "99")], tables(is, { year: true }));
    await unplaced([`Data!${place}`], [[place, "99"]], [`Data!${head}`]);
  });

  it.each<[string, string, Changes, Changes?]>([
    ["nothing in its table changed", "B3", { F20: "a note" }],
    ["numbers above and below it changed", "B4", { B3: 55, B5: 66 }],
    ["a number above it was not measured after all", "B5", { B4: "n/a" }],
    ["a number changed beside words over a missing value", "B5", { B3: 55 }, { C4: "n/a" }],
    ["words above it changed that head nothing", "C5", { C3: "lost" }],
    ["the unit of a later table changed", "B3", { B8: "g" }],
    ["the unit of an earlier table changed", "B9", { B2: "g" }],
    ["another column's unit changed", "C4", { D2: "mm" }],
    ["something below the table changed", "B5", { A14: "Total", B14: 33 }],
  ])("puts an entry in its place when %s", async (_, place, change, was = {}) => {
    for (const where of [{}, { year: true }]) {
      name++;
      disk = new Uint8Array(tables(was, where));
      await leave(
        [enter(place, place.startsWith("C") ? "99 lost" : "99")],
        tables({ ...was, ...change }, where),
      );
      const state = await keep();
      expect(state.message).toBeUndefined();
      expect(cell(place)).toContain("99");
      for (const [other, value] of Object.entries(change))
        expect(cell(other)).toContain(`${value}`);
    }
  });

  /** A table under a merged heading, and another one below it that has its own. */
  const spans = (
    change: Changes = {},
    merges: readonly string[] = ["A1:C1"],
    { gap = false, tall = false } = {},
  ) => {
    const cells = new Map<string, string | number>();
    const table = (top: number, over: string) => {
      const [left = "", first = ""] = tall ? ["ID", over] : [over];
      cells.set(`A${top}`, left);
      if (first) cells.set(`B${top}`, first);
      const next = top + (gap ? 2 : 1);
      if (!tall) cells.set(`A${next}`, "Sample ID");
      cells.set(`B${next}`, "Before").set(`C${next}`, "After").set(`D${next}`, "Age");
      for (const [index, id] of ["S1", "S2", "S3"].entries()) {
        const row = next + 1 + index;
        cells.set(`A${row}`, id).set(`B${row}`, 5 + index);
        cells.set(`C${row}`, 10 + index).set(`D${row}`, 40 + index);
      }
    };
    table(1, "Mass (mg)");
    table(11, "Dose (ml)");
    return bookOf(cells, change, merges);
  };
  const across = ["A1:C1"];
  const deep = ["A1:A2", "B1:C1", "A11:A12", "B11:C11"];

  it.each<[string, string, string, Changes, readonly string[], (readonly string[])?, object?]>([
    ["at its left edge", "A3", "A1", { A1: "Mass (g)" }, across],
    ["inside it", "B3", "A1", { A1: "Mass (g)" }, across],
    ["at its right edge", "C3", "A1", { A1: "Mass (g)" }, across],
    ["further down", "C5", "A1", { A1: "Mass (g)" }, across],
    ["when it is gone", "C3", "A1", { A1: undefined }, across],
    ["when it reaches less far", "C3", "A1", {}, across, ["A1:B1"]],
    ["when it reaches further", "D3", "A1", {}, across, ["A1:D1"]],
    ["when it was taken apart", "B3", "A1", {}, across, []],
    ["when it was merged", "C3", "A1", {}, [], across],
    ["when it was taken apart and changed", "C3", "A1", { A1: "Mass (g)" }, across, []],
    ["over an empty row", "C4", "A1", { A1: "Mass (g)" }, across, across, { gap: true }],
    ["over an empty row, reaching less far", "C4", "A1", {}, across, ["A1:B1"], { gap: true }],
    ["beside a tall one", "C3", "B1", { B1: "Mass (g)" }, deep, deep, { tall: true }],
    ["that is tall", "A4", "A1", { A1: "Subject" }, deep, deep, { tall: true }],
    ["in several rows", "C4", "A1", { A1: "Mass (g)" }, ["A1:C2"], ["A1:C2"], { gap: true }],
  ])(
    "does not put an entry under another merged heading, %s",
    async (_, place, head, change, was, is = was, form = {}) => {
      disk = new Uint8Array(spans({}, was, form));
      await leave([enter(place, "99"), enter("F20", "mine")], spans(change, is, form));
      await unplaced(
        [`Data!${place}`],
        [
          [place, "99"],
          ["F20", ">mine<"],
        ],
        [`Data!${head}`],
      );
    },
  );

  it.each<[string, string, Changes, readonly string[], (readonly string[])?, object?]>([
    ["nothing in its table changed", "C3", { H20: "a note" }, across],
    ["it is beside the heading that changed", "D3", { A1: "Mass (g)" }, across],
    ["it is beside a shorter one that changed", "C3", { A1: "Mass (g)" }, ["A1:B1"]],
    ["the heading still reaches over it", "B3", {}, across, ["A1:B1"]],
    ["the heading begins in its column", "A3", {}, across, []],
    ["numbers under the heading changed", "C3", { C4: 77 }, across],
    ["the next table's heading changed", "C3", { A11: "Dose (l)" }, ["A1:C1", "A11:C11"]],
    ["the last table's heading changed", "C13", { A1: "Mass (g)" }, ["A1:C1", "A11:C11"]],
    ["the last table's heading reaches less far", "C13", {}, across, ["A1:B1"]],
    ["the last tall table's changed", "C13", { B1: "Mass (g)" }, deep, deep, { tall: true }],
    ["the tall heading beside it changed", "C3", { A1: "Subject" }, deep, deep, { tall: true }],
  ])(
    "puts an entry in its place under merged headings when %s",
    async (_, place, change, was, is = was, form = {}) => {
      disk = new Uint8Array(spans({}, was, form));
      await leave([enter(place, "99")], spans(change, is, form));
      const state = await keep();
      expect(state.message).toBeUndefined();
      expect(cell(place)).toContain("99");
      for (const [other, value] of Object.entries(change))
        expect(cell(other)).toContain(`${value}`);
    },
  );

  it("knows merged headings over each other, and leaves the merged values of a form alone", async () => {
    const levels = (mass: string, title = "Study 5") =>
      bookOf(
        new Map<string, string | number>([
          ["A1", title],
          ["A2", mass],
          ["D2", "Notes"],
          ["A3", "Sample ID"],
          ["B3", "Before"],
          ["C3", "After"],
          ["D3", "State"],
          ...[4, 5, 6].flatMap((row): [string, string | number][] => [
            [`A${row}`, `S${row}`],
            [`B${row}`, row],
            [`C${row}`, 2 * row],
            [`D${row}`, "ok"],
          ]),
        ]),
        {},
        ["A1:D1", "A2:C2"],
      );
    for (const place of ["A5", "B5", "C5"]) {
      name++;
      disk = new Uint8Array(levels("Mass (mg)"));
      await leave([enter(place, "S99")], levels("Mass (g)"));
      await unplaced([`Data!${place}`], [[place, ">S99<"]], ["Data!A2"]);
    }
    name++;
    disk = new Uint8Array(levels("Mass (mg)"));
    await leave([enter("D5", "lost")], levels("Mass (g)"));
    await keep();
    expect(cell("D5")).toContain(">lost<");
    name++;
    disk = new Uint8Array(levels("Mass (mg)"));
    await leave([enter("D5", "lost")], levels("Mass (mg)", "Study 6"));
    await unplaced(["Data!D5"], [["D5", ">lost<"]], ["Data!A1"]);

    const form = (site: string) =>
      bookOf(
        new Map([
          ["A1", "Visit"],
          ["A2", "Name"],
          ["B2", "Dana"],
          ["A3", "Site"],
          ["B3", site],
          ["A4", "Doctor"],
          ["B4", "Levi"],
        ]),
        {},
        ["B2:D2", "B3:D3", "B4:D4"],
      );
    name++;
    disk = new Uint8Array(form("North"));
    await leave([enter("B4", "Cohen")], form("South"));
    await keep();
    expect(cell("B4")).toContain(">Cohen<");
    expect(cell("B3")).toContain(">South<");
  });

  it("tells tables apart that have merged headings only", async () => {
    const book = (first: string, merges = ["B1:C1", "B6:C6"]) =>
      bookOf(
        new Map<string, string | number>(
          [1, 6].flatMap((top): [string, string | number][] => [
            [`A${top}`, "ID"],
            [`B${top}`, top === 1 ? first : "Dose"],
            [`A${top + 1}`, "S1"],
            [`B${top + 1}`, 1],
            [`C${top + 1}`, 2],
          ]),
        ),
        {},
        merges,
      );
    disk = new Uint8Array(book("Mass"));
    await leave([enter("C7", "99")], book("Volume"));
    await keep();
    expect(cell("C7")).toContain("<v>99</v>");
    name++;
    disk = new Uint8Array(book("Mass"));
    await leave([enter("C2", "99")], book("Volume"));
    await unplaced(["Data!C2"], [["C2", "<v>99</v>"]], ["Data!B1"]);
  });

  it("knows the headings of a table with merged titles over later parts", async () => {
    const parts = (tier: string) =>
      bookOf(
        new Map<string, string | number>([
          ["A1", "ID"],
          ["B1", "Site"],
          ["C1", tier],
          ["A2", "S1"],
          ["B2", "North"],
          ["C2", 1],
          ["A4", "Added later"],
          ["A5", "S2"],
          ["B5", "South"],
          ["C5", 2],
          ["A7", "Added last"],
          ["A8", "S3"],
          ["B8", "West"],
          ["C8", 3],
        ]),
        {},
        ["A4:C4", "A7:C7"],
      );
    for (const place of ["C5", "C8"]) {
      name++;
      disk = new Uint8Array(parts("Tier"));
      await leave([enter(place, "99")], parts("Dose"));
      await unplaced([`Data!${place}`], [[place, "<v>99</v>"]], ["Data!C1"]);
    }
  });

  it.each<[string, string, Changes, readonly string[], object?, Changes?]>([
    ["over the table", "C3", { A1: "Mass (g)" }, ["A1"]],
    ["that is gone", "C3", { A1: undefined }, ["A1"]],
    ["that is new", "C3", { A1: "Mass (g)" }, ["A1"], {}, { A1: undefined }],
    ["over an empty row", "C4", { A1: "Mass (g)" }, ["A1"], { gap: true }],
    ["over the table it is in, not another", "C13", { A1: "Mass (g)", A11: "Dose (l)" }, ["A11"]],
    ["over another table", "C13", { A1: "Mass (g)" }, []],
    ["over a later table", "C3", { A11: "Dose (l)" }, []],
    ["over nothing, only a note", "C3", { H20: "a note", D5: 50 }, []],
  ])(
    "names a changed title that is not merged, and keeps the entry: %s",
    async (_, place, change, titles, form = {}, was = {}) => {
      disk = new Uint8Array(spans(was, [], form));
      await leave([enter(place, "99")], spans({ ...was, ...change }, [], form));
      const outside = disk;
      const document = await open("keep");
      const { message, dirty } = document.snapshot();
      expect(disk).toEqual(outside);
      expect(dirty).toBe(true);
      const cells = titles.map((title) => `Data!${title}`);
      if (cells.length === 0) expect(message).toBeUndefined();
      else {
        expect(message).toMatchObject({ kind: "clashes", cells: [], titles: cells });
        expect(sheetMessage(message!, mSource)).toEqual({
          label: `Also changed in the file: ${cells.join(", ")}`,
        });
      }
      await document.save();
      await document.close();
      expect(cell(place)).toContain("<v>99</v>");
      for (const [other, value] of Object.entries(change))
        if (value === undefined) expect(cell(other)).toBe("");
        else expect(cell(other)).toContain(`${value}`);
      const again = await open();
      expect(again.snapshot()).toMatchObject({ dirty: false, changed: false, message: undefined });
      await again.close();
    },
  );

  it("names cells it replaced before a title it left, and only refuses for real conflicts", async () => {
    // Another value is taken for this row's new one only if a name in the row is nowhere else.
    const other = { A13: "T1" };
    disk = new Uint8Array(spans(other, []));
    await leave([enter("C3", "99")], spans({ ...other, A1: "Mass (g)", C3: 77 }, []));
    const { message } = await keep();
    expect(message).toMatchObject({ kind: "clashes", cells: ["Data!C3"], titles: ["Data!A1"] });
    expect(sheetMessage(message!, mSource)).toEqual({
      label: "Also changed in the file: Data!C3, Data!A1",
      detail: "Not replaced: Data!A1",
    });
    expect(cell("C3")).toContain("<v>99</v>");
    expect(cell("A1")).toContain(">Mass (g)<");

    // What a cell is about, and a title changed here and there, are real conflicts.
    const mine = enter("C3", "99");
    for (const [edits, outside, cells, changed] of [
      [[mine], { A1: "Mass (g)", C2: "Later" }, ["Data!C3"], ["Data!C2"]],
      [[mine], { A1: "Mass (g)", A3: "S9" }, ["Data!C3"], ["Data!A3"]],
      [[enter("A1", "Weight"), mine], { A1: "Mass (g)" }, ["Data!A1"], ["Data!A1"]],
    ] as const) {
      name++;
      disk = new Uint8Array(spans({}, []));
      await leave([...edits], spans(outside, []));
      await unplaced([...cells], [["C3", "<v>99</v>"]], [...changed]);
    }
  });

  const full = () =>
    vi
      .spyOn(sheetDrafts, "begin")
      .mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
  /** Its own IDs in the second table, so that a new value in the first is taken for the same sample's. */
  const book = (change: Changes = {}) => spans({ A13: "T1", ...change }, []);

  it.each<[string, Changes, readonly string[], readonly string[]]>([
    ["a title changed", { A1: "Mass (g)" }, [], ["Data!A1"]],
    ["a cell was replaced", { A1: "Mass (g)", C3: 77 }, ["Data!C3"], ["Data!A1"]],
    ["nothing near changed", { H20: "a note" }, [], []],
  ])("first says that edits are not kept, when %s", async (_, change, cells, titles) => {
    disk = new Uint8Array(book());
    await leave([enter("C3", "99")], book(change));
    const outside = disk;
    const failing = full();
    const document = await open("keep");
    failing.mockRestore();
    const { message } = document.snapshot();
    expect(message?.kind).toBe("unkept");
    const named = [...cells, ...titles];
    const { label, detail } = sheetMessage(message!, mSource);
    expect(label).toBe("Save soon. These edits are not kept if Scient closes.");
    if (named.length === 0) expect(detail).toBeUndefined();
    else expect(detail).toContain(`Also changed in the file: ${named.join(", ")}`);
    document.dismiss("message");
    const next = document.snapshot().message;
    if (named.length === 0) expect(next).toBeUndefined();
    else expect(next).toMatchObject({ kind: "clashes", cells, titles });
    await document.close();
    expect(disk).toEqual(outside);
    // The decision was made, so it is not asked for again.
    const again = await open();
    expect(again.waits).toBe(false);
    expect(again.snapshot()).toMatchObject({ dirty: true, changed: false });
    await again.save();
    await again.close();
    expect(cell("C3")).toContain("<v>99</v>");
  });

  it("names what else changed until the edits are saved, also after closing", async () => {
    const told = { kind: "clashes", cells: ["Data!C3"], titles: ["Data!A1"] };
    disk = new Uint8Array(book());
    await leave([enter("C3", "99")], book({ A1: "Mass (g)", C3: 77 }));
    await (await open("keep")).close();
    const document = await open();
    expect(document.snapshot()).toMatchObject({ dirty: true, changed: false, message: told });
    await run(document, enter("B4", "8"));
    expect(document.snapshot().message).toMatchObject(told);
    // Without the edits there is nothing to tell.
    await run(document, undo, undo);
    expect(document.snapshot()).toMatchObject({ dirty: false, message: undefined });
    await run(document, { kind: "redo" });
    expect(document.snapshot().message).toMatchObject(told);
    await document.save();
    expect(document.snapshot()).toMatchObject({ dirty: false, message: undefined });
    await run(document, enter("B5", "9"));
    expect(document.snapshot().message).toBeUndefined();
    await document.close();
    const again = await open();
    expect(again.snapshot()).toMatchObject({ dirty: true, message: undefined });
    await again.close();
    expect(cell("C3")).toContain("<v>99</v>");
    expect(cell("A1")).toContain(">Mass (g)<");
  });

  it("does not name them again once dismissed, though a failed save in between keeps them", async () => {
    disk = new Uint8Array(book());
    await leave([enter("C3", "99")], book({ A1: "Mass (g)" }));
    const document = await open("keep", () => Promise.reject(new TypeError("connection lost")));
    await document.save();
    expect(document.snapshot().message?.kind).toBe("unconfirmed");
    document.dismiss("message");
    expect(document.snapshot().message).toMatchObject({ kind: "clashes", titles: ["Data!A1"] });
    document.dismiss("message");
    expect(document.snapshot().message).toBeUndefined();
    await run(document, enter("B4", "8"));
    expect(document.snapshot().message).toBeUndefined();
    await document.close();
    const again = await open("keep");
    expect(again.snapshot()).toMatchObject({ dirty: true, message: undefined });
    await again.close();
  });

  it("does not name them after a save that arrived without an answer", async () => {
    disk = new Uint8Array(book());
    await leave([enter("C3", "99")], book({ A1: "Mass (g)" }));
    const document = await open("keep", async (input) => {
      await store(input);
      throw new TypeError("connection lost");
    });
    await document.save();
    await run(document, enter("B4", "8"));
    expect(document.snapshot().message?.kind).toBe("clashes");
    document.noticed(await officeRevision(disk));
    await until(() => expect(document.snapshot().message).toBeUndefined());
    await document.close();
    const again = await open();
    expect(again.snapshot()).toMatchObject({ dirty: true, changed: false, message: undefined });
    await again.close();
  });

  it.each([false, true])(
    "names them only while the kept edits can still be there, storage failing: %s",
    async (fails) => {
      const told = { kind: "clashes", cells: ["Data!C3"], titles: ["Data!A1"] };
      disk = new Uint8Array(book());
      await leave([enter("C3", "99")], book({ A1: "Mass (g)", C3: 77 }));
      const failing = fails ? full() : undefined;
      const document = await open("keep");
      failing?.mockRestore();
      document.dismiss(fails ? "message" : "notes");
      await run(document, undo);
      expect(document.snapshot().message).toBeUndefined();
      await run(document, { kind: "redo" });
      expect(document.snapshot().message).toMatchObject(told);
      await run(document, undo, enter("B14", "8"));
      expect(document.snapshot()).toMatchObject({ dirty: true, message: undefined });
      await document.close();
      const again = await open();
      expect(again.snapshot()).toMatchObject({ dirty: true, changed: false, message: undefined });
      await again.save();
      await again.close();
      expect(cell("C3")).toContain("<v>77</v>");
      expect(cell("B14")).toContain("<v>8</v>");
    },
  );

  describe("when this window alone has them", () => {
    const note = { H20: "a note" };
    type Write = "begin" | "append" | "update" | "claim" | "take" | "remove";
    /** Every one of these writes fails until storing works again. */
    const broken = (...writes: readonly Write[]) => {
      const spies = writes.map((write) =>
        vi
          .spyOn(sheetDrafts, write)
          .mockRejectedValue(new DOMException("full", "QuotaExceededError")),
      );
      return () => spies.forEach((spy) => spy.mockRestore());
    };
    const changes = async (document: SheetDocument, change: Changes = note) => {
      disk = new Uint8Array(book(change));
      expect(document.noticed(await officeRevision(disk))).toBe(false);
      expect(document.snapshot()).toMatchObject({ changed: true, dirty: true });
    };
    /** Opens the file again as the surface does: the new view does not wait for the old one to finish. */
    const again = async (from: SheetDocument, resolve: Resolve = "ask", save = store) => {
      const outside = disk;
      const closing = from.close();
      const next = await open(resolve, save);
      await closing;
      expect(disk).toEqual(outside);
      return next;
    };
    const arrives = async (document: SheetDocument, value = "99") => {
      expect(document.snapshot()).toMatchObject({ dirty: true, changed: false });
      await document.save();
      expect(document.snapshot()).toMatchObject({ dirty: false, message: undefined });
      await document.close();
      expect(cell("C3")).toContain(`<v>${value}</v>`);
      const later = await open();
      expect(later.waits).toBe(false);
      expect(later.snapshot()).toMatchObject({ dirty: false, changed: false, message: undefined });
      await later.close();
    };

    it.each<[string, readonly Write[], boolean]>([
      ["the first edit does not fit", ["begin"], false],
      ["a later edit does not fit", ["begin", "append"], true],
      ["nothing can be written", ["begin", "append", "update", "remove"], true],
      [
        "the store does not even open",
        ["claim", "take", "begin", "append", "update", "remove"],
        false,
      ],
    ])("Keep takes the latest edits along when %s", async (_, writes, earlier) => {
      for (const recovers of [false, true]) {
        name++;
        disk = new Uint8Array(book());
        const document = await open();
        if (earlier) await run(document, enter("C3", "55"));
        const works = broken(...writes);
        await run(document, enter("C3", "99"));
        await until(() => expect(document.snapshot().message?.kind).toBe("unkept"));
        await changes(document);
        if (recovers) works();
        const next = await again(document, "keep");
        if (!recovers) expect(next.snapshot().message?.kind).toBe("unkept");
        await arrives(next);
        works();
        expect(cell("H20")).toContain(">a note<");
      }
    });

    it("waits for writes that are still under way", async () => {
      // The lock of the file is only waited for so long, so the order must not hang on it.
      vi.stubGlobal("navigator", { language: "en-US" });
      disk = new Uint8Array(book());
      const document = await open();
      const { begin } = sheetDrafts;
      let go = () => {};
      const waits = new Promise<void>((resolve) => (go = resolve));
      const slow = vi.spyOn(sheetDrafts, "begin").mockImplementationOnce(async (...input) => {
        await waits;
        return begin(...input);
      });
      await run(document, enter("C3", "99"));
      await changes(document);
      const closing = document.close();
      const opening = open("keep");
      go();
      const next = await opening;
      await closing;
      slow.mockRestore();
      await arrives(next);
      expect(cell("H20")).toContain(">a note<");
    });

    it("stores everything with the next edit once storing works again", async () => {
      disk = new Uint8Array(book());
      let document = await open();
      await run(document, enter("C3", "55"));
      const works = broken("claim", "take", "begin", "append", "update", "remove");
      await run(document, enter("C3", "98"));
      document = await again(document);
      await run(document, enter("C3", "99"));
      // Twice in a row, and the store still has the first of them.
      document = await again(document);
      expect(document.snapshot()).toMatchObject({ dirty: true, message: { kind: "unkept" } });
      works();
      await run(document, enter("B14", "8"));
      await until(() => expect(document.snapshot().message).toBeUndefined());
      const { draft } = await sheetDrafts.claim(document["key"], document["owner"]);
      expect(draft?.commands).toHaveLength(4);
      await arrives(document);
      expect(cell("B14")).toContain("<v>8</v>");
    });

    it("has the latest of them when the store can be read again only after a second time", async () => {
      disk = new Uint8Array(book());
      let document = await open();
      await run(document, enter("C3", "55"));
      const works = broken("claim", "take", "begin", "append", "update", "remove");
      await run(document, enter("C3", "98"));
      document = await again(document);
      await run(document, enter("C3", "99"));
      await document.close();
      works();
      await arrives(await open());
    });

    it("does not write over a draft that it could not read", async () => {
      disk = new Uint8Array(book());
      let document = await open();
      await run(document, enter("B14", "8"));
      await document.close();
      vi.spyOn(sheetDrafts, "claim").mockRejectedValueOnce(new Error("busy"));
      document = await open();
      await run(document, enter("C3", "99"));
      await until(() => expect(document.snapshot().message?.kind).toBe("unkept"));
      // What was typed here stays on show, and the other is offered once it is saved.
      let next = await again(document);
      expect(next.snapshot()).toMatchObject({ dirty: true, changed: false, unkept: true });
      await next.save();
      await next.close();
      expect(cell("C3")).toContain("<v>99</v>");
      expect(cell("B14")).toContain("<v>6</v>");
      next = await open();
      expect(next.waits).toBe(true);
      next = await again(next, "keep");
      await arrives(next);
      expect(cell("B14")).toContain("<v>8</v>");
    });

    it("remembers a Discard when the store cannot be read at that moment", async () => {
      for (const lasting of [false, true]) {
        name++;
        disk = new Uint8Array(book());
        const document = await open();
        await run(document, enter("C3", "99"));
        await changes(document);
        const works = lasting ? broken("claim", "take", "remove", "begin") : broken("claim");
        const next = await again(document, "discard");
        expect(next.snapshot()).toMatchObject({ dirty: false, changed: false, message: undefined });
        await next.close();
        works();
        const later = await open();
        expect(later.waits).toBe(false);
        expect(later.snapshot()).toMatchObject({ dirty: false, message: undefined });
        await later.close();
        expect(cell("C3")).toContain("<v>10</v>");
      }
    });

    it("takes along what is typed at that moment", async () => {
      disk = new Uint8Array(book());
      const document = await open();
      const works = broken("begin", "append");
      await run(document, enter("C3", "55"));
      await changes(document);
      const typing = document.enterLeft({ kind: "enter", sheet: 0, at: at("C3"), text: "99" });
      const next = await again(document, "keep");
      await typing;
      works();
      await arrives(next);
    });

    it("keeps them within reach when they no longer fit, and offers a copy", async () => {
      disk = new Uint8Array(book());
      const document = await open();
      const works = broken("begin", "append", "update");
      await run(document, enter("C3", "99"));
      await changes(document, { A3: "S9" });
      let next = await again(document, "keep");
      for (const resolve of ["ask", "keep"] as const) {
        expect(next.waits).toBe(true);
        expect(next.snapshot()).toMatchObject({ changed: true, editable: false });
        expect(cell("C3", 1, await next.mine())).toContain("<v>99</v>");
        next = await again(next, resolve);
      }
      const { message, unkept } = next.snapshot();
      expect(message).toMatchObject({ kind: "unplaced", changed: ["Data!A3"] });
      expect(sheetMessage(message!, mSource, { unkept }).label).toBe(
        "Your edits no longer fit the file. It changed at Data!A3. These edits are not kept if Scient closes.",
      );
      works();
      // Once it fits, it is in the store, for a window that knows nothing of this one.
      next = await again(next);
      expect(next.waits).toBe(true);
      expect((await sheetDrafts.claim(next["key"], "another")).draft?.commands).toHaveLength(1);
      await next.close();
    });

    it("lets go of them on Discard, and only then", async () => {
      for (const works of [true, false]) {
        name++;
        disk = new Uint8Array(book());
        const document = await open();
        const restore = broken("begin", "append");
        await run(document, enter("C3", "99"));
        await changes(document);
        if (works) restore();
        const next = await again(document, "discard");
        expect(next.waits).toBe(false);
        expect(next.snapshot()).toMatchObject({ dirty: false, changed: false });
        await next.close();
        restore();
        const later = await open();
        expect(later.waits).toBe(false);
        expect(later.snapshot().dirty).toBe(false);
        await later.close();
        expect(cell("C3")).toContain("<v>10</v>");
      }
    });

    it("has them after leaving the file and coming back, and not once they are undone or saved", async () => {
      disk = new Uint8Array(book());
      const works = broken("begin", "append", "update");
      let document = await open();
      await run(document, enter("C3", "99"));
      document = await again(document);
      expect(document.snapshot()).toMatchObject({ dirty: true, message: { kind: "unkept" } });
      await run(document, enter("B14", "8"));
      document = await again(document);
      await run(document, undo, undo);
      document = await again(document);
      expect(document.snapshot()).toMatchObject({ dirty: false, message: undefined });
      await run(document, enter("C3", "98"));
      document = await again(document);
      await arrives(document, "98");
      works();
      expect(cell("B14")).toContain("<v>6</v>");
    });

    it("knows a save that arrives after the file was left", async () => {
      disk = new Uint8Array(book());
      const works = broken("begin", "append", "update");
      let answer = () => {};
      const waits = new Promise<void>((resolve) => (answer = resolve));
      const document = await open("ask", async (input) => {
        const saved = await store(input);
        await waits;
        return saved;
      });
      await run(document, enter("C3", "99"));
      const saving = document.save();
      await until(() => expect(cell("C3")).toContain("<v>99</v>"));
      await document.close();
      answer();
      await saving;
      disk = new Uint8Array(book({ C3: 84 }));
      const later = await open();
      expect(later.waits).toBe(false);
      expect(later.snapshot()).toMatchObject({ dirty: false, changed: false });
      await later.close();
      works();
    });

    it("goes on with its own when another window left a draft, and offers that after", async () => {
      disk = new Uint8Array(book());
      const document = await open();
      const works = broken("begin", "append");
      await run(document, enter("C3", "99"));
      await document.close();
      works();
      const key = document["key"];
      const { base, state } = {
        base: document["base"],
        state: { ...document["draft"], by: "another" },
      };
      await sheetDrafts.claim(key, "another");
      const commands = [enter("B14", "8")];
      await sheetDrafts.begin(key, "another", { base, state, commands });
      let next = await open();
      expect(next.snapshot()).toMatchObject({ dirty: true, changed: false });
      await next.save();
      await next.close();
      expect(cell("C3")).toContain("<v>99</v>");
      expect(cell("B14")).toContain("<v>6</v>");
      next = await open();
      expect(next.waits).toBe(true);
      next = await again(next, "keep");
      await arrives(next);
      expect(cell("B14")).toContain("<v>8</v>");
    });
  });

  describe("when Scient was closed in between", () => {
    const writes = ["claim", "take", "begin", "append", "update", "remove"] as const;
    /** Of this window, and of the last one after it. */
    let stores = new Set([sheetDrafts]);
    const failing = (...which: readonly (typeof writes)[number][]) => {
      const full = new DOMException("full", "QuotaExceededError");
      const spies = [...stores].flatMap((one) =>
        which.map((write) => vi.spyOn(one, write).mockRejectedValue(full)),
      );
      return () => spies.forEach((spy) => spy.mockRestore());
    };
    /** Only what is stored on the computer is left of the window before. */
    const restarted = async (resolve: Resolve = "ask") =>
      open(resolve, store, await nextDocument());
    const nextDocument = async () => {
      vi.stubGlobal("window", undefined);
      vi.resetModules();
      const { SheetDocument: Next } = await import("./sheetDocument");
      stores = new Set([sheetDrafts, (await import("./sheetDrafts")).sheetDrafts]);
      vi.stubGlobal("window", newWindow());
      return Next;
    };
    /** Stops without closing the file, or having the time to say so. */
    const stops = (document: SheetDocument) => document["unlock"]?.();
    /** Quits, or loads the page again, with the file open, or with edits of it that only this window has. */
    const quits = (document: SheetDocument, how = "pagehide") => {
      window.dispatchEvent(new Event(how));
      stops(document);
    };
    const fresh = () => {
      name++;
      disk = new Uint8Array(book());
    };
    /** The store has 55 and takes nothing more. The window has 99. */
    const behind = async (save: typeof saveOfficeFile = store) => {
      fresh();
      const document = await open("ask", save);
      await run(document, enter("C3", "55"));
      await document["keeping"];
      const works = failing(...writes);
      await run(document, enter("C3", "99"));
      await until(() => expect(document.snapshot().unkept).toBe(true));
      return { document, works };
    };
    const quiet = async (value: string) => {
      const later = await restarted();
      expect(later.waits).toBe(false);
      expect(later.snapshot()).toMatchObject({ dirty: false, changed: false, message: undefined });
      await later.close();
      expect(cell("C3")).toContain(`<v>${value}</v>`);
    };

    it.each(["right away", "after Keep", "and the file changed again"])(
      "does not offer an older draft of what was saved, %s",
      async (how) => {
        let { document, works } = await behind();
        if (how === "after Keep") {
          disk = new Uint8Array(book({ H20: "a note" }));
          document.noticed(await officeRevision(disk));
          const closing = document.close();
          document = await open("keep");
          await closing;
        }
        await document.save();
        expect(document.snapshot()).toMatchObject({
          dirty: false,
          unkept: false,
          message: undefined,
        });
        await document.close();
        works();
        expect(cell("C3")).toContain("<v>99</v>");
        if (how === "and the file changed again") disk = new Uint8Array(book({ C3: 84 }));
        await quiet(how === "and the file changed again" ? "84" : "99");
        // The draft is gone by now, so nothing depends on the note any more.
        localStorage.removeItem(`scient:sheet-saved:${document["key"]}`);
        await quiet(how === "and the file changed again" ? "84" : "99");
      },
    );

    it("does not offer it when Scient stops right after the save", async () => {
      const { document, works } = await behind();
      await document.save();
      stops(document);
      works();
      await quiet("99");
    });

    it("offers it when the save had no answer", async () => {
      for (const outside of [false, true]) {
        const { document, works } = await behind(() => Promise.reject(new TypeError("offline")));
        await document.save();
        expect(document.snapshot().message?.kind).toBe("unconfirmed");
        await document.close();
        quits(document);
        works();
        if (outside) disk = new Uint8Array(book({ H20: "a note" }));
        const asked = await restarted();
        expect(asked.waits).toBe(true);
        await asked.close();
        const later = await restarted("keep");
        expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
        await later.save();
        await later.close();
        expect(cell("C3")).toContain("<v>55</v>");
      }
    });

    it("knows a save whose answer was lost", async () => {
      const { document, works } = await behind(async (input) => {
        await store(input);
        throw new TypeError("offline");
      });
      await document.save();
      expect(document.snapshot().message?.kind).toBe("unconfirmed");
      stops(document);
      works();
      await quiet("99");
    });

    it("still has what was typed while saving", async () => {
      fresh();
      let answer = () => {};
      const waits = new Promise<void>((resolve) => (answer = resolve));
      const document = await open("ask", async (input) => {
        const saved = await store(input);
        await waits;
        return saved;
      });
      await run(document, enter("C3", "99"));
      const saving = document.save();
      await until(() => expect(cell("C3")).toContain("<v>99</v>"));
      await run(document, enter("B14", "8"));
      await document["keeping"];
      const works = failing(...writes);
      answer();
      await saving;
      stops(document);
      works();
      disk = new Uint8Array(book({ C3: 84 }));
      const later = await restarted("keep");
      expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
      await later.save();
      await later.close();
      expect(cell("C3")).toContain("<v>84</v>");
      expect(cell("B14")).toContain("<v>8</v>");
    });

    /** 55 is saved, and 99 typed and stored, before the answer. From then on, the store takes nothing. */
    const twice = async () => {
      fresh();
      let answer = () => {};
      const waits = new Promise<void>((resolve) => (answer = resolve));
      const document = await open("ask", async (input) => {
        const saved = await store(input);
        await waits;
        return saved;
      });
      await run(document, enter("C3", "55"));
      const saving = document.save();
      await until(() => expect(cell("C3")).toContain("<v>55</v>"));
      const earlier = disk;
      await run(document, enter("C3", "99"));
      await document["keeping"];
      const works = failing(...writes);
      answer();
      await saving;
      expect(document.snapshot().dirty).toBe(true);
      return { document, earlier, works };
    };

    it.each(["", ", brought to a changed file"])(
      "leaves an earlier version alone that the file was put back to%s",
      async (brought) => {
        const { document, earlier, works } = await twice();
        let last = document;
        if (brought) {
          disk = new Uint8Array(book({ C3: 55, H20: "a note" }));
          document.noticed(await officeRevision(disk));
          const closing = document.close();
          last = await open("keep");
          await closing;
        }
        await last.save();
        expect(last.snapshot().dirty).toBe(false);
        expect(cell("C3")).toContain("<v>99</v>");
        await last.close();
        works();
        disk = earlier;
        await quiet("55");
        expect(disk).toBe(earlier);
      },
    );

    /** Saves, and lets go of it: the file gets the bytes only once `arrives` is called, or never. */
    const sending = () => {
      let sent: Sent | undefined;
      const save = async (input: Sent) => {
        sent = input;
        throw new TypeError("timeout");
      };
      return { save, arrives: () => store(sent!) };
    };

    it.each(["and is noticed", "while it is closed", "and it saves"])(
      "has a save that arrives late without what it could not store, %s",
      async (when) => {
        const { save, arrives } = sending();
        const { document, works } = await behind(save);
        await document.save();
        await document.close();
        quits(document);
        works();
        const next = await restarted("keep");
        expect(next.snapshot()).toMatchObject({ dirty: true, changed: false });
        await run(next, enter("B14", "8"));
        await next["keeping"];
        if (when !== "while it is closed") await arrives();
        if (when === "and is noticed") expect(next.noticed(await officeRevision(disk))).toBe(true);
        if (when === "and it saves") {
          await next.save();
          expect(next.snapshot()).toMatchObject({ dirty: true, changed: true });
          expect(cell("C3")).toContain("<v>99</v>");
        }
        await next.close();
        if (when === "while it is closed") await arrives();
        // The edit made since goes there without a question.
        const later = await restarted();
        expect(later.waits).toBe(false);
        expect(later.snapshot()).toMatchObject({ dirty: true, changed: false, message: undefined });
        await later.save();
        await later.close();
        expect(cell("C3")).toContain("<v>99</v>");
        expect(cell("B14")).toContain("<v>8</v>");
        await quiet("99");
      },
    );

    it("goes on after a late save that has all it stored", async () => {
      fresh();
      const { save, arrives } = sending();
      const document = await open("ask", save);
      await run(document, enter("C3", "55"), enter("C3", "99"));
      await document.save();
      await document.close();
      const next = await restarted("keep");
      await run(next, enter("B14", "8"));
      await next.close();
      await arrives();
      const later = await restarted();
      expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
      await later.save();
      await later.close();
      expect(cell("B14")).toContain("<v>8</v>");
      await quiet("99");
    });

    it.each([
      [false, ""],
      [true, ""],
      [true, ", and it cannot be noted down"],
    ])(
      "knows a late answer for edits it opened again from this window, with more since: %s%s",
      async (more, unnoted) => {
        let answer = () => {};
        const waits = new Promise<void>((resolve) => (answer = resolve));
        let went = () => {};
        const sent = new Promise<void>((resolve) => (went = resolve));
        const { document, works } = await behind(async (input) => {
          went();
          await waits;
          return store(input);
        });
        const saving = document.save();
        await sent;
        await document.close();
        const second = await open();
        if (more) await run(second, enter("B14", "8"));
        await second.close();
        const { setItem } = localStorage;
        if (unnoted)
          localStorage.setItem = () => {
            throw new DOMException("full", "QuotaExceededError");
          };
        answer();
        await saving;
        localStorage.setItem = setItem;
        works();
        disk = new Uint8Array(book({ C3: 84 }));
        const third = await open();
        expect(third.waits).toBe(more);
        await third.close();
        if (more) {
          const kept = await open("keep");
          expect(kept.snapshot()).toMatchObject({ dirty: true, message: undefined });
          await kept.save();
          await kept.close();
          expect(cell("B14")).toContain("<v>8</v>");
        }
        await quiet("84");
      },
    );

    it("does not offer what was undone before another edit", async () => {
      fresh();
      const document = await open();
      await run(document, enter("C3", "55"));
      await document["keeping"];
      const works = failing(...writes);
      await run(document, undo);
      expect(document.snapshot().dirty).toBe(false);
      await run(document, enter("B14", "8"));
      await document.close();
      works();
      await quiet("10");
    });

    it.each(["keep", "discard"] as const)(
      "%s is about the edits on show, and leaves another draft alone",
      async (resolve) => {
        fresh();
        const first = await open();
        await run(first, enter("C3", "55"));
        await first.close();
        vi.spyOn(sheetDrafts, "claim").mockRejectedValueOnce(new Error("busy"));
        const next = await open();
        await run(next, enter("C3", "99"));
        await next["keeping"];
        disk = new Uint8Array(book({ H20: "a note" }));
        expect(next.noticed(await officeRevision(disk))).toBe(false);
        const closing = next.close();
        const decided = await open(resolve);
        await closing;
        if (resolve === "keep") {
          expect(decided.snapshot()).toMatchObject({ dirty: true, unkept: true });
          await decided.save();
          expect(cell("C3")).toContain("<v>99</v>");
        }
        await decided.close();
        const later = await restarted();
        expect(later.waits).toBe(true);
        expect(cell("C3", 1, await later.mine())).toContain("<v>55</v>");
        await later.close();
      },
    );

    it.each(["keep", "discard"] as const)(
      "%s asks again when the edits on show are not what is there any more",
      async (resolve) => {
        fresh();
        const document = await open();
        await run(document, enter("C3", "99"));
        disk = new Uint8Array(book({ H20: "a note" }));
        expect(document.noticed(await officeRevision(disk))).toBe(false);
        await document["keeping"];
        const state = { ...document["draft"], by: "another" };
        const draft = { base: document["base"], state, commands: [enter("C3", "55")] };
        await document.close();
        await sheetDrafts.claim(document["key"], "another");
        await sheetDrafts.begin(document["key"], "another", draft);
        const asked = await open(resolve);
        expect(asked.waits).toBe(true);
        expect(cell("C3", 1, await asked.mine())).toContain("<v>55</v>");
        await asked.close();
      },
    );

    it("says that the edits are only here, also when a save failed for sure", async () => {
      const { document, works } = await behind(async ({ mutationId }) => {
        const failure = "operation_failed";
        const message = "The disk is full.";
        throw new OfficeSaveError({
          mutationId,
          failure,
          message,
          publicationOutcome: "unchanged",
        });
      });
      await document.save();
      const state = document.snapshot();
      expect(sheetMessage(state.message!, mSource, state).label).toBe(
        "Not saved. The disk is full. These edits are not kept if Scient closes.",
      );
      await document.close();
      works();
    });

    it.each([true, false])(
      "asks when nothing tells whether the edits after a save were saved too, and they were: %s",
      async (saved) => {
        const { document, earlier, works } = await twice();
        const { setItem } = localStorage;
        localStorage.setItem = () => {
          throw new DOMException("full", "QuotaExceededError");
        };
        // The answer to the first save could be noted, but not what came after it.
        localStorage.removeItem(`scient:sheet-saved:${document["key"]}`);
        if (saved) {
          await document.save();
          expect(cell("C3")).toContain("<v>99</v>");
          expect(document.snapshot().message).toEqual({ kind: "leftover" });
        }
        await document.close();
        works();
        localStorage.setItem = setItem;
        disk = earlier;
        const asked = await restarted();
        expect(asked.waits).toBe(true);
        expect(cell("C3", 1, await asked.mine())).toContain("<v>99</v>");
        await asked.save();
        await asked.close();
        expect(disk).toBe(earlier);
        const kept = await restarted("keep");
        expect(kept.snapshot()).toMatchObject({ dirty: true, message: undefined });
        await kept.save();
        await kept.close();
        await quiet("99");
      },
    );

    describe("with an undo of a save that may still arrive", () => {
      const undone = async (value: string) => {
        const later = await restarted();
        expect(later.waits).toBe(false);
        expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
        await later.save();
        await later.close();
        await quiet(value);
      };

      it("keeps it when one write fails on closing, after an earlier save", async () => {
        fresh();
        const { save, arrives } = sending();
        let saves = 0;
        const document = await open("ask", (input) => (++saves === 1 ? store(input) : save(input)));
        await run(document, enter("C3", "55"));
        await document.save();
        await run(document, enter("C3", "99"));
        await document.save();
        await run(document, undo);
        await document["keeping"];
        const failed = vi.spyOn(sheetDrafts, "update").mockRejectedValueOnce(new Error("busy"));
        await document.close();
        failed.mockRestore();
        await arrives();
        await undone("55");
      });

      it.each(["in this window", "in this window, still failing", "after a restart"])(
        "keeps it when closing could not be stored, and the file is opened again before that: %s",
        async (where) => {
          fresh();
          const { save, arrives } = sending();
          const document = await open("ask", save);
          await run(document, enter("C3", "55"));
          await document.save();
          await run(document, undo);
          await document["keeping"];
          const works = failing("update", "begin");
          await document.close();
          if (!where.includes("failing")) works();
          if (where !== "after a restart") await (await open()).close();
          quits(document);
          works();
          if (where !== "in this window") await (await restarted()).close();
          await arrives();
          expect(cell("C3")).toContain("<v>55</v>");
          await undone("10");
        },
      );

      it.each(["cut off", "closed but not stored"])(
        "keeps it when nothing tells how the session ended, and the save arrives after that: %s",
        async (how) => {
          fresh();
          const { save, arrives } = sending();
          const document = await open("ask", save);
          await run(document, enter("C3", "55"));
          await document.save();
          await run(document, undo);
          await document["keeping"];
          const works = failing("update", "begin");
          if (how === "cut off") stops(document);
          else await document.close();
          works();
          const next = await restarted();
          // With everything undone there is nothing to decide.
          expect(next.snapshot()).toMatchObject({ dirty: false, changed: false });
          await next.close();
          await arrives();
          expect(cell("C3")).toContain("<v>55</v>");
          await undone("10");
        },
      );

      it.each([false, true])(
        "knows which edits it had, in a list that goes on from another: %s",
        async (more) => {
          fresh();
          const { save, arrives } = sending();
          await leave([enter("C3", "55")], new Uint8Array(disk));
          const document = await open("ask", save);
          await run(document, enter("C3", "99"));
          await document["keeping"];
          const works = failing("update", "begin");
          await document.save();
          works();
          await document.close();
          const next = await restarted("keep");
          expect(next["draft"].sends).toMatchObject([{ count: 2 }]);
          await run(next, undo);
          if (more) await run(next, enter("B14", "8"));
          await next.close();
          await arrives();
          expect(cell("C3")).toContain("<v>99</v>");
          await undone("55");
          if (more) expect(cell("B14")).toContain("<v>8</v>");
        },
      );

      it.each(["the store", "a note"])(
        "asks when an earlier build left it in %s",
        async (where) => {
          fresh();
          const document = await open("ask", async (input) => {
            await store(input);
            throw new TypeError("timeout");
          });
          await run(document, enter("C3", "99"));
          await document.save();
          await run(document, undo);
          await document.close();
          const { key, owner } = { key: document["key"], owner: document["owner"] };
          const { draft } = await sheetDrafts.claim(key, owner);
          const { sends, rests: _, ...state } = draft!.state;
          const sent = { sent: sends![0] };
          await sheetDrafts.update(
            key,
            owner,
            where === "the store" ? { ...state, ...sent } : state,
          );
          const { by, revision } = state;
          if (where === "a note")
            localStorage.setItem(
              `scient:sheet-saved:${key}`,
              JSON.stringify({ [by]: { revision, saved: 0, ...sent } }),
            );
          const saved = disk;
          const asked = await restarted();
          expect(asked.snapshot()).toMatchObject({ changed: true, unsure: true });
          expect(cell("C3", 1, await asked.mine())).toContain("<v>10</v>");
          await asked.save();
          await asked.close();
          expect(disk).toBe(saved);
          const kept = await restarted("keep");
          await kept.save();
          await kept.close();
          await quiet("10");
        },
      );
    });

    /** 55 is saved, and that was stored. Then 99 is typed and stored too. */
    const confirmed = async (
      save: typeof saveOfficeFile = store,
      before: () => void = () => undefined,
    ) => {
      fresh();
      const document = await open("ask", save);
      await run(document, enter("C3", "55"));
      await document.save();
      await document["keeping"];
      const earlier = disk;
      await run(document, enter("C3", "99"));
      await document["keeping"];
      expect(document.snapshot()).toMatchObject({ dirty: true, unkept: false });
      before();
      return { document, earlier };
    };
    /** From now on nothing on this computer can be written. */
    const outage = () => {
      const works = failing(...writes);
      const { setItem, removeItem } = localStorage;
      localStorage.setItem = localStorage.removeItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
      return () => {
        works();
        Object.assign(localStorage, { setItem, removeItem });
      };
    };
    /** Asks, loses neither version, and goes on asking until someone decides. */
    const asks = async (value: string) => {
      const before = disk;
      for (let times = 0; times < 2; times++) {
        const asked = await restarted();
        expect(asked.snapshot()).toMatchObject({ changed: true, unsure: true });
        expect(cell("C3", 1, await asked.mine())).toContain(`<v>${value}</v>`);
        await asked.save();
        await asked.close();
        expect(disk).toBe(before);
      }
    };
    /** Has the edits as if nothing had happened, however often it is opened. */
    const goesOn = async (value: string) => {
      const before = disk;
      for (let times = 0; times < 2; times++) {
        const later = await restarted();
        expect(later.waits).toBe(false);
        expect(later.snapshot()).toMatchObject({ dirty: true, changed: false, message: undefined });
        expect(disk).toBe(before);
        if (times === 0) await later.close();
        else await later.save();
        if (times === 1) await later.close();
      }
      expect(cell("C3")).toContain(`<v>${value}</v>`);
    };

    describe("after a save that was confirmed", () => {
      it.each(["closed", "stopped", "quit"])(
        "asks when later edits were saved with nothing to tell so, and the file was put back: %s",
        async (how) => {
          const { document, earlier } = await confirmed();
          const works = outage();
          await document.save();
          expect(cell("C3")).toContain("<v>99</v>");
          expect(document.snapshot().message).toEqual({ kind: "leftover" });
          if (how === "closed") await document.close();
          else if (how === "quit") quits(document);
          else stops(document);
          works();
          disk = earlier;
          await asks("99");
          const kept = await restarted("keep");
          expect(kept.snapshot()).toMatchObject({ dirty: true, changed: false });
          expect(disk).toBe(earlier);
          await kept.save();
          await kept.close();
          await quiet("99");
        },
      );

      it("lets go of them on Discard", async () => {
        const { document, earlier } = await confirmed();
        const works = outage();
        await document.save();
        await document.close();
        works();
        disk = earlier;
        const discarded = await restarted("discard");
        expect(discarded.snapshot()).toMatchObject({ dirty: false, changed: false });
        await discarded.close();
        await quiet("55");
      });

      it.each(["closed", "pagehide", "scient:quit"])(
        "goes on without a question when they were not saved: %s",
        async (how) => {
          const { document } = await confirmed();
          if (how === "closed") await document.close();
          else quits(document, how);
          await goesOn("99");
        },
      );

      it.each(["the last edit", "anything"])(
        "goes on without a question when the draft store failed before quitting, and did not take %s",
        async (what) => {
          const works: (() => void)[] = [];
          const { document } = await confirmed(store, () => {
            works.push(failing(...(what === "anything" ? writes : (["append"] as const))));
          });
          await run(document, enter("B14", "8"));
          await document["keeping"];
          expect(document.snapshot()).toMatchObject({ dirty: true, unkept: true });
          quits(document);
          for (const work of works) work();
          // What could not be stored is gone with the window, as was said. The rest is not doubted.
          await goesOn("99");
        },
      );

      it("asks when it was cut off, for they may have been saved", async () => {
        const { document } = await confirmed();
        stops(document);
        await asks("99");
      });

      it("asks when nothing could be written from before closing, though they were not saved", async () => {
        const { document } = await confirmed();
        const works = outage();
        await document.close();
        works();
        await asks("99");
      });

      it("asks when that save failed, and only the edits tell of it", async () => {
        let saves = 0;
        const { document } = await confirmed((input) =>
          ++saves === 1 ? store(input) : Promise.reject(new TypeError("offline")),
        );
        const works = outage();
        await document.save();
        await document.close();
        works();
        expect(cell("C3")).toContain("<v>55</v>");
        await asks("99");
      });

      it.each(["closed", "quit"])("does not trust an earlier session that was %s", async (how) => {
        const { document, earlier } = await confirmed();
        if (how === "closed") await document.close();
        else quits(document);
        const next = await restarted();
        const works = outage();
        await next.save();
        expect(cell("C3")).toContain("<v>99</v>");
        await next.close();
        works();
        disk = earlier;
        await asks("99");
      });

      it("does not trust the time before the same view went on", async () => {
        const { document, earlier } = await confirmed();
        await document.close();
        await show(document);
        expect(document.snapshot()).toMatchObject({ dirty: true, changed: false });
        const works = outage();
        await document.save();
        expect(cell("C3")).toContain("<v>99</v>");
        await document.close();
        works();
        disk = earlier;
        await asks("99");
      });

      it("does not trust a close that this window went on from", async () => {
        const { document, earlier } = await confirmed();
        const works = failing(...writes);
        await run(document, enter("B14", "8"));
        await document.close();
        const next = await open();
        expect(next.snapshot()).toMatchObject({ dirty: true, unkept: true });
        const all = outage();
        await next.save();
        expect(cell("C3")).toContain("<v>99</v>");
        await next.close();
        all();
        works();
        disk = earlier;
        await asks("99");
      });

      it.each([
        ["nothing against it", undefined],
        ["another file against it", "veto"],
        ["an edit after it", "edit"],
      ])("does not take being asked about an update for the end, with %s", async (_, then) => {
        const { document, earlier } = await confirmed();
        if (then === "veto")
          window.addEventListener("beforeunload", (event) => event.preventDefault());
        const asking = new Event("beforeunload", { cancelable: true });
        expect(window.dispatchEvent(asking)).toBe(then !== "veto");
        if (then === "edit") {
          await run(document, enter("B14", "8"));
          await document["keeping"];
        }
        const works = outage();
        await document.save();
        expect(cell("C3")).toContain("<v>99</v>");
        stops(document);
        works();
        disk = earlier;
        await asks("99");
      });

      it("goes on without a question when it quit after being asked about an update", async () => {
        const { document } = await confirmed();
        window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
        quits(document);
        await goesOn("99");
      });

      it("does not take a page that can come back for one that is gone", async () => {
        const { document, earlier } = await confirmed();
        window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
        const works = outage();
        await document.save();
        stops(document);
        works();
        disk = earlier;
        await asks("99");
      });

      it.each(["the same view", "another view"])(
        "does not trust a close whose edits only this window had, once %s went on",
        async (view) => {
          const { document, earlier } = await confirmed();
          const works = failing(...writes);
          await document.close();
          const all = outage();
          if (view === "the same view") await show(document);
          const next = view === "the same view" ? document : await open();
          expect(next.snapshot()).toMatchObject({ dirty: true, changed: false });
          await next.save();
          expect(cell("C3")).toContain("<v>99</v>");
          stops(next);
          all();
          works();
          disk = earlier;
          await asks("99");
        },
      );

      it("does not trust a failed close of the same view, once it stores again", async () => {
        const { document, earlier } = await confirmed();
        const works = failing(...writes);
        await run(document, enter("B14", "8"));
        await document.close();
        works();
        await show(document);
        await run(document, enter("B15", "9"));
        await document["keeping"];
        expect(document.snapshot()).toMatchObject({ dirty: true, unkept: false });
        const all = outage();
        await document.save();
        expect(cell("C3")).toContain("<v>99</v>");
        stops(document);
        all();
        disk = earlier;
        await asks("99");
      });

      it.each([
        ["its workbook is written", "scient:quit"],
        ["its workbook is written", "closed"],
        ["it is sent", "scient:quit"],
        ["it is sent", "closed"],
      ])("does not trust an end that came while %s: %s", async (when, how) => {
        const held = Promise.withResolvers<void>();
        const reached = Promise.withResolvers<void>();
        let holds = false;
        const waits = async () => {
          if (!holds) return;
          reached.resolve();
          await held.promise;
        };
        const { document, earlier } = await confirmed(async (input) => {
          if (when === "it is sent") await waits();
          return store(input);
        });
        const engine = document["engine"]!;
        const call = engine.call.bind(engine);
        vi.spyOn(engine, "call").mockImplementation(async (method, ...rest) => {
          if (method === "save" && when !== "it is sent") await waits();
          return call(method, ...rest);
        });
        holds = true;
        const saving = document.save();
        await reached.promise;
        if (how === "closed") await document.close();
        else window.dispatchEvent(new Event(how));
        const works = outage();
        held.resolve();
        await saving;
        expect(cell("C3")).toContain("<v>99</v>");
        stops(document);
        works();
        disk = earlier;
        await asks("99");
      });

      it("goes on without a question when it was closed during a save, once that has its answer", async () => {
        const held = Promise.withResolvers<void>();
        let saves = 0;
        const { document } = await confirmed(async (input) => {
          if (++saves > 1) await held.promise;
          return store(input);
        });
        const saving = document.save();
        await until(() => expect(saves).toBe(2));
        await run(document, enter("C3", "77"));
        await document.close();
        held.resolve();
        await saving;
        await document["keeping"];
        expect(cell("C3")).toContain("<v>99</v>");
        await goesOn("77");
      });

      it.each([false, true])(
        "goes on without a question when it is opened again during a save, and asks if it ends then: %s",
        async (ends) => {
          const held = Promise.withResolvers<void>();
          let saves = 0;
          const { document, earlier } = await confirmed(async (input) => {
            if (++saves > 1) await held.promise;
            return store(input);
          });
          const saving = document.save();
          await until(() => expect(saves).toBe(2));
          await document.close();
          const next = await open();
          expect(next.snapshot()).toMatchObject({ dirty: true, changed: false });
          if (!ends) {
            held.resolve();
            await saving;
            await next.save();
            expect(next.snapshot()).toMatchObject({ dirty: false, changed: false });
            await next.close();
            await quiet("99");
            return;
          }
          window.dispatchEvent(new Event("scient:quit"));
          const works = outage();
          held.resolve();
          await saving;
          expect(cell("C3")).toContain("<v>99</v>");
          stops(next);
          works();
          disk = earlier;
          await asks("99");
        },
      );

      it("learns of a save that began before the file was opened again", async () => {
        const held = Promise.withResolvers<void>();
        let saves = 0;
        const { document, earlier } = await confirmed(async (input) => {
          if (++saves > 1) await held.promise;
          return store(input);
        });
        const saving = document.save();
        await until(() => expect(saves).toBe(2));
        await document.close();
        const next = await open();
        const works = outage();
        held.resolve();
        await saving;
        expect(cell("C3")).toContain("<v>99</v>");
        await until(() => expect(next.snapshot().dirty).toBe(false));
        disk = earlier;
        works();
        await next.close();
        await quiet("55");
      });

      it("goes on without a question when it is opened again during a save of kept edits", async () => {
        const { document } = await confirmed();
        await document.close();
        disk = new Uint8Array(book({ C3: 55, H20: "a note" }));
        const held = Promise.withResolvers<void>();
        const sent = Promise.withResolvers<void>();
        const kept = await open("keep", async (input) => {
          sent.resolve();
          await held.promise;
          return store(input);
        });
        const saving = kept.save();
        await sent.promise;
        await kept.close();
        const next = await open();
        expect(next.snapshot()).toMatchObject({ dirty: true, changed: false });
        held.resolve();
        await saving;
        await next.save();
        await next.close();
        await quiet("99");
      });

      it("still asks in the same window when the question could not be stored", async () => {
        const { document } = await confirmed();
        stops(document);
        const Next = await nextDocument();
        const works = failing("update");
        for (let times = 0; times < 2; times++) {
          const asked = await open("ask", store, Next);
          expect(asked.snapshot()).toMatchObject({ changed: true, unsure: true });
          await asked.close();
        }
        works();
        const kept = await open("keep", store, Next);
        expect(kept.snapshot()).toMatchObject({ dirty: true, changed: false });
        await kept.save();
        await kept.close();
        await quiet("99");
      });

      it("does not save after its end, unless that can be taken back", async () => {
        const { document, earlier } = await confirmed();
        window.dispatchEvent(new Event("scient:quit"));
        const works = outage();
        await document.save();
        expect(disk).toBe(earlier);
        expect(document.snapshot()).toMatchObject({
          dirty: true,
          saving: false,
          message: { kind: "failed" },
        });
        works();
        await document.save();
        expect(document.snapshot()).toMatchObject({ dirty: false, message: undefined });
        await document.close();
        await quiet("99");
      });

      it("does not trust an end after which it saved", async () => {
        const { document, earlier } = await confirmed();
        window.dispatchEvent(new Event("scient:quit"));
        const revision = document["draft"].revision;
        const failed = failing(...writes);
        const { setItem } = localStorage;
        // Taking it back is all that can still be written.
        let left = 1;
        localStorage.setItem = (...input) => {
          if (left-- <= 0) throw new DOMException("full", "QuotaExceededError");
          setItem.apply(localStorage, input);
        };
        await document.save();
        expect(document["draft"].revision).not.toBe(revision);
        stops(document);
        localStorage.setItem = setItem;
        failed();
        disk = earlier;
        await asks("99");
      });

      it("does not ask about a file closed before it was read", async () => {
        const { document } = await confirmed();
        await document.close();
        const Next = await nextDocument();
        const next = make("ask", store, Next);
        const leaving = new AbortController();
        const last = [...stores][1]!;
        const { claim } = last;
        let answer = () => {};
        const waits = new Promise<void>((resolve) => (answer = resolve));
        const claimed = vi
          .spyOn(last, "claim")
          .mockImplementation((...input) => waits.then(() => claim(...input)));
        const opening = show(next, leaving.signal).catch(() => undefined);
        await until(() => expect(claimed).toHaveBeenCalled());
        leaving.abort();
        vi.useFakeTimers({ toFake: ["setTimeout"] });
        const closed = next.close();
        // Everything that closing can do before the store answers.
        await vi.advanceTimersByTimeAsync(0);
        vi.useRealTimers();
        answer();
        await closed;
        await opening;
        await goesOn("99");
      });
    });

    describe("after a save whose answer was lost", () => {
      /** 55 is in the file. 99 was sent, and `arrives` has it written, now or later. */
      const lost = async (reaches: boolean) => {
        let saves = 0;
        let sent: Sent | undefined;
        const { document, earlier } = await confirmed(async (input) => {
          if (++saves === 1) return store(input);
          sent = input;
          if (reaches) await store(input);
          throw new TypeError("offline");
        });
        await document.save();
        expect(document.snapshot().message?.kind).toBe("unconfirmed");
        return { document, earlier, arrives: () => store(sent!) };
      };
      const putBack = async (how: string, reaches = true) => {
        const { document, ...rest } = await lost(reaches);
        if (how === "closed") await document.close();
        else quits(document, how);
        disk = rest.earlier;
        return rest;
      };

      it.each([
        ["closed", true],
        ["pagehide", true],
        ["scient:quit", true],
        ["scient:quit", false],
      ])("asks when the file is as it was before: %s, saved %s", async (how, reaches) => {
        await putBack(how, reaches);
        await asks("99");
        const kept = await restarted("keep");
        await kept.save();
        await kept.close();
        await quiet("99");
      });

      it("asks in the same window too, once the file was closed", async () => {
        const { document, earlier } = await lost(true);
        await document.close();
        disk = earlier;
        const next = await open();
        expect(next.snapshot()).toMatchObject({ changed: true, unsure: true });
        await next.save();
        await next.close();
        expect(disk).toBe(earlier);
        const discarded = await open("discard");
        expect(discarded.snapshot()).toMatchObject({ dirty: false, changed: false });
        await discarded.close();
        await quiet("55");
      });

      it("asks in the same window when nothing of it could be stored", async () => {
        const { document, works } = await behind(async (input) => {
          await store(input);
          throw new TypeError("offline");
        });
        const earlier = disk;
        await document.save();
        await document.close();
        disk = earlier;
        const next = await open();
        expect(next.snapshot()).toMatchObject({ changed: true, unsure: true });
        await next.close();
        const kept = await open("keep");
        expect(kept.snapshot()).toMatchObject({ dirty: true, changed: false });
        await kept.close();
        const again = await open();
        expect(again.snapshot()).toMatchObject({ dirty: true, changed: false });
        works();
        await again.save();
        await again.close();
        await quiet("99");
      });

      it.each(["the file has it", "it was put back later"])(
        "does not ask when nothing is newer: %s",
        async (when) => {
          const { document, earlier } = await lost(true);
          quits(document);
          await quiet("99");
          if (when === "the file has it") return;
          disk = earlier;
          await quiet("55");
        },
      );

      it("does not ask again after Keep, until another save has no answer", async () => {
        await putBack("scient:quit");
        await asks("99");
        await (await restarted("keep")).close();
        for (const how of ["closed", "quit"]) {
          const later = await restarted();
          expect(later.waits).toBe(false);
          expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
          await run(later, enter("B14", "8"));
          if (how === "closed") await later.close();
          else {
            await later["keeping"];
            quits(later);
          }
        }
        const earlier = disk;
        const again = await open(
          "ask",
          async (input) => {
            await store(input);
            throw new TypeError("offline");
          },
          await nextDocument(),
        );
        expect(again.waits).toBe(false);
        await again.save();
        quits(again);
        disk = earlier;
        await asks("99");
      });

      it("does not ask again after Keep when only the draft store failed", async () => {
        await putBack("scient:quit");
        const kept = await restarted("keep");
        const works = failing("update", "begin", "append");
        await run(kept, enter("B14", "8"));
        await kept.close();
        quits(kept);
        works();
        await goesOn("99");
      });

      it.each([
        ["only the draft store could take note of it", false],
        ["the draft store could not take note of it", true],
      ])("asks again after Keep when the next save has no answer, and %s", async (_, full) => {
        await putBack("scient:quit");
        const Page = await nextDocument();
        const kept = await open(
          "keep",
          async (input) => {
            await store(input);
            throw new TypeError("offline");
          },
          Page,
        );
        const earlier = disk;
        // Scient was about to quit, and did not.
        quits(kept);
        await kept["keeping"];
        const works = full ? failing("update", "begin", "append") : () => {};
        await kept.save();
        expect(kept.snapshot().message?.kind).toBe("unconfirmed");
        if (full) quits(kept);
        else await kept.close();
        works();
        disk = earlier;
        if (full) return asks("99");
        const next = await open("ask", store, Page);
        expect(next.waits).toBe(true);
        await next.close();
      });

      it("is done with a save that turns out to have arrived, though the next one failed", async () => {
        let saves = 0;
        const { document } = await confirmed(async (input) => {
          const { mutationId } = input;
          saves += 1;
          if (saves === 1) return store(input);
          if (saves === 2) await store(input);
          if (saves === 3) return store(input);
          throw new OfficeSaveError(
            saves === 2
              ? { message: "?", mutationId, failure: "recovery_required" }
              : {
                  message: "no",
                  mutationId,
                  failure: "operation_failed",
                  publicationOutcome: "unchanged",
                },
          );
        });
        await document.save();
        await run(document, enter("B14", "8"));
        await document.save();
        expect(saves).toBe(4);
        expect(document["draft"].sends ?? []).toEqual([]);
        quits(document);
        const later = await restarted();
        expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
        await later.save();
        await later.close();
        expect(cell("B14")).toContain("<v>8</v>");
        await quiet("99");
      });

      it.each([false, true])(
        "has each undo count against it when it arrives after Keep: sent again %s",
        async (again) => {
          const { arrives } = await putBack("scient:quit", false);
          const kept = await open(
            "keep",
            async ({ mutationId }) => {
              throw new OfficeSaveError({
                message: "no",
                mutationId,
                failure: "operation_failed",
                publicationOutcome: "unchanged",
              });
            },
            await nextDocument(),
          );
          if (again) await kept.save();
          await run(kept, undo);
          expect(kept.snapshot()).toMatchObject({ dirty: false });
          await kept.close();
          await arrives();
          expect(cell("C3")).toContain("<v>99</v>");
          const later = await restarted();
          expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
          await later.save();
          await later.close();
          await quiet("55");
        },
      );

      it.each(["neither", "the first", "the second"])(
        "asks about two of them unless the file has all edits: it has %s",
        async (which) => {
          const versions: Uint8Array<ArrayBuffer>[] = [];
          let saves = 0;
          const save = async (input: Sent) => {
            if (++saves === 1) return store(input);
            versions.push(new Uint8Array(input.bytes));
            const { mutationId } = input;
            throw new OfficeSaveError({ message: "?", mutationId, failure: "recovery_required" });
          };
          const { document, earlier } = await confirmed(save);
          await document.save();
          await document.close();
          const chosen = await open("keep", save);
          await run(chosen, enter("C3", "77"));
          await chosen.save();
          expect(chosen["draft"].sends).toHaveLength(2);
          quits(chosen);
          disk = which === "neither" ? earlier : versions[which === "the first" ? 0 : 1]!;
          if (which === "the second") return quiet("77");
          await asks("77");
          const kept = await restarted("keep");
          await run(kept, undo);
          await kept.save();
          await kept.close();
          await quiet("99");
        },
      );

      it.each(["was put back", "arrives late"])(
        "still counts with it when sending it again surely failed: it %s",
        async (when) => {
          let saves = 0;
          let sent!: Sent;
          const { document, earlier } = await confirmed(async (input) => {
            if (++saves === 1) return store(input);
            const { mutationId } = input;
            if (saves === 2) {
              sent = input;
              if (when === "was put back") await store(input);
              throw new TypeError("offline");
            }
            expect(mutationId).toBe(sent.mutationId);
            throw new OfficeSaveError({
              message: "no",
              mutationId,
              failure: "operation_failed",
              publicationOutcome: "unchanged",
            });
          });
          await document.save();
          disk = earlier;
          await document.save();
          expect(saves).toBe(3);
          if (when === "was put back") {
            quits(document);
            return asks("99");
          }
          await run(document, undo);
          await document.close();
          await store(sent);
          const later = await restarted();
          expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
          await later.save();
          await later.close();
          await quiet("55");
        },
      );

      it("does not ask after a save that surely failed", async () => {
        let saves = 0;
        const { document } = await confirmed(async (input) => {
          if (++saves === 1) return store(input);
          const { mutationId } = input;
          throw new OfficeSaveError({
            message: "no",
            mutationId,
            failure: "operation_failed",
            publicationOutcome: "unchanged",
          });
        });
        await document.save();
        quits(document);
        await goesOn("99");
      });
    });

    describe("before a new request, while a save is not accounted for", () => {
      type Answer = "is lost" | "says nothing" | "fails" | "needs recovery" | "is read-only";
      /**
       * A server with receipts. From the second save on, `answers` are what comes back, whatever happened. That second
       * save is written, unless it is refused at once, and then put back.
       */
      const server = (...answers: Answer[]) => {
        const receipts = new Map<string, string>();
        const requests: string[] = [];
        const save = async (input: Sent) => {
          const { mutationId } = input;
          const refuse = (more: object = {}) =>
            new OfficeSaveError({
              message: "no",
              mutationId,
              failure: "operation_failed",
              ...more,
            });
          requests.push(mutationId);
          const answer = requests.length > 1 ? answers.shift() : undefined;
          const known = receipts.get(mutationId);
          const refused = answer === "fails" || answer === "is read-only";
          if (!answer || (requests.length === 2 && !refused)) {
            const currentRevision = await officeRevision(disk);
            if (known && known !== currentRevision)
              throw refuse({ failure: "revision_conflict", currentRevision });
            const earlier = disk;
            const { revision } = known ? { revision: known } : await store(input);
            receipts.set(mutationId, revision);
            if (!answer) return { mutationId, revision };
            disk = earlier;
          }
          if (answer === "is lost") throw new TypeError("offline");
          if (answer === "fails") throw refuse({ publicationOutcome: "unchanged" });
          if (answer === "is read-only") throw refuse({ failure: "read_only_in_files" });
          throw refuse(answer === "needs recovery" ? { failure: "recovery_required" } : {});
        };
        return { save, requests };
      };
      const unresolved: Answer[][] = [
        ["is lost"],
        ["is lost", "says nothing"],
        ["is lost", "says nothing", "says nothing"],
        ["is lost", "says nothing", "is lost", "says nothing"],
        ["is lost", "fails"],
        ["is lost", "fails", "fails"],
        ["is lost", "is read-only", "is read-only"],
        ["is lost", "needs recovery"],
        ["is lost", "needs recovery", "needs recovery"],
        ["says nothing", "says nothing"],
        ["needs recovery"],
        ["needs recovery", "needs recovery"],
      ];

      it.each(unresolved.map((answers) => [answers.join(", "), answers] as const))(
        "leaves alone what was put back, however often it is saved: %s",
        async (_, answers) => {
          const { save, requests } = server(...answers);
          const { document, earlier } = await confirmed(save);
          for (let i = 0; i < 8; i++) await document.save();
          expect(disk).toBe(earlier);
          expect(new Set(requests).size).toBe(2);
          expect(document.snapshot()).toMatchObject({ dirty: true, changed: true });
          // Edits, and undoing them, go on.
          await run(document, enter("B14", "7"), undo, enter("B14", "8"));
          await document.close();
          const later = await open("ask", save);
          expect(later.waits).toBe(true);
          await later.save();
          await later.close();
          expect(disk).toBe(earlier);
          const kept = await open("keep", save);
          expect(kept.snapshot()).toMatchObject({ dirty: true, changed: false });
          await kept.save();
          expect(kept.snapshot()).toMatchObject({ dirty: false, changed: false });
          expect(cell("B14")).toContain("<v>8</v>");
          await run(kept, enter("C3", "101"));
          await kept.save();
          expect(kept.snapshot()).toMatchObject({ dirty: false, message: undefined });
          await kept.close();
          await quiet("101");
        },
      );

      it("asks when the server never tells, instead of sending the same for ever", async () => {
        const { save, requests } = server(
          ...Array.from({ length: 9 }, () => "says nothing" as const),
        );
        const { document, earlier } = await confirmed(save);
        const kinds: unknown[] = [];
        for (let i = 0; i < 4; i++) {
          await document.save();
          const { message, changed, unsure } = document.snapshot();
          kinds.push(changed ? { unsure } : message?.kind);
        }
        expect(kinds).toEqual(["unconfirmed", "unconfirmed", { unsure: true }, { unsure: true }]);
        expect(requests).toHaveLength(3);
        expect(requests[2]).toBe(requests[1]);
        await document.close();
        const kept = await open("keep", store);
        expect(disk).toBe(earlier);
        await kept.save();
        await kept.close();
        await quiet("99");
      });

      it.each(["discard", "undo"] as const)("goes on after %s", async (how) => {
        const { save } = server("is lost", "says nothing", "says nothing");
        const { document, earlier } = await confirmed(save);
        for (let i = 0; i < 4; i++) await document.save();
        await document.close();
        const next = await open(how === "undo" ? "keep" : how, save);
        if (how === "undo") await run(next, undo);
        expect(next.snapshot()).toMatchObject({ dirty: false, changed: false });
        expect(disk).toBe(earlier);
        await run(next, enter("B14", "8"));
        await next.save();
        expect(next.snapshot()).toMatchObject({ dirty: false, changed: false });
        await next.close();
        expect(cell("B14")).toContain("<v>8</v>");
        await quiet("55");
      });

      it.each([
        ["fails", ["fails", "fails", "fails"]],
        ["is read-only", ["is read-only", "is read-only"]],
      ] as const)("does not ask when each save surely failed: %s", async (_, answers) => {
        const { save, requests } = server(...answers);
        const { document } = await confirmed(save);
        for (const _answer of answers) {
          await document.save();
          expect(document.snapshot()).toMatchObject({ dirty: true, changed: false });
          expect(document.snapshot().message?.kind).toBe("failed");
        }
        await document.close();
        const next = await open("ask", save);
        expect(next.waits).toBe(false);
        await next.save();
        expect(next.snapshot()).toMatchObject({ dirty: false, message: undefined });
        expect(requests).toHaveLength(answers.length + 2);
        await next.close();
        await quiet("99");
      });
    });

    describe("when it is opened again during a save", () => {
      /** Does as the server: one save at a time, and the same request is answered the same way. */
      const slow = async (how: "arrives" | "is lost" | "is put back" | "fails" | "is unclear") => {
        const started = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const answers = new Map<string, string>();
        const requests: string[] = [];
        let busy = false;
        const save = async (input: Sent) => {
          const { mutationId } = input;
          const refuse = (more: object) =>
            new OfficeSaveError({
              message: "no",
              mutationId,
              failure: "operation_failed",
              ...more,
            });
          expect(busy).toBe(false);
          busy = true;
          try {
            requests.push(mutationId);
            const known = answers.get(mutationId);
            if (known) {
              const currentRevision = await officeRevision(disk);
              if (known !== currentRevision)
                throw refuse({ failure: "revision_conflict", currentRevision });
              return { mutationId, revision: known };
            }
            const second = requests.length === 2;
            if (second) {
              started.resolve();
              await resume.promise;
              if (how === "fails") throw refuse({ publicationOutcome: "unchanged" });
            }
            const earlier = disk;
            const answer = await store(input);
            answers.set(mutationId, answer.revision);
            if (!second || how === "arrives") return answer;
            if (how !== "is lost") disk = earlier;
            if (how === "is unclear") throw refuse({ failure: "recovery_required" });
            throw new TypeError("offline");
          } finally {
            busy = false;
          }
        };
        const { document, earlier } = await confirmed(save);
        const saving = document.save();
        await started.promise;
        const ends = async () => {
          resume.resolve();
          await saving;
        };
        return { document, earlier, save, ends, requests };
      };

      /** The server found that the file was put back. That is a question too, and nothing is written until then. */
      const protects = async (value: string) => {
        const before = disk;
        for (let i = 0; i < 2; i++) {
          const later = await restarted();
          expect(later.waits).toBe(true);
          expect(cell("C3", 1, await later.mine())).toContain(`<v>${value}</v>`);
          await later.save();
          await later.close();
          expect(disk).toBe(before);
        }
      };

      it.each([
        ["right away", false],
        ["with more typed", true],
      ])("leaves alone what was put back when the answer is lost: %s", async (_, more) => {
        const { document, earlier, save, ends, requests } = await slow("is put back");
        await document.close();
        const next = await open("ask", save);
        expect(next.waits).toBe(false);
        if (more) await run(next, enter("B14", "8"));
        await ends();
        expect(next.snapshot()).toMatchObject({ dirty: true, changed: false });
        expect(next.snapshot().message?.kind).toBe("unconfirmed");
        expect(next.noticed(await officeRevision(disk))).toBe(false);
        await next.save();
        expect(requests[2]).toBe(requests[1]);
        expect(next.snapshot()).toMatchObject({ dirty: true, changed: true });
        await next.save();
        expect(disk).toBe(earlier);
        expect(requests).toHaveLength(3);
        await next.close();
        await protects("99");
        const kept = await restarted("keep");
        await kept.save();
        await kept.close();
        if (more) expect(cell("B14")).toContain("<v>8</v>");
        await quiet("99");
      });

      it.each(["arrives", "is lost", "is put back", "fails"] as const)(
        "has a second save wait for the first, which %s",
        async (how) => {
          const { document, earlier, save, ends, requests } = await slow(how);
          await document.close();
          const next = await open("ask", save);
          await run(next, enter("B14", "7"));
          const waiting = next.save();
          await until(() => expect(next.snapshot().saving).toBe(true));
          // Typing goes on, and is saved with the rest.
          await run(next, enter("B14", "8"));
          expect(requests).toHaveLength(2);
          await ends();
          await waiting;
          expect(next.snapshot()).toMatchObject({
            saving: false,
            dirty: how === "is put back",
            changed: how === "is put back",
            message: undefined,
          });
          await next.close();
          if (how === "is put back") {
            expect(disk).toBe(earlier);
            return protects("99");
          }
          expect(cell("B14")).toContain("<v>8</v>");
          await quiet("99");
        },
      );

      it("does not go on with a save that waited once the file was closed", async () => {
        const { document, earlier, save, ends, requests } = await slow("is put back");
        await document.close();
        const next = await open("ask", save);
        const waiting = next.save();
        await until(() => expect(next.snapshot().saving).toBe(true));
        await next.close();
        await ends();
        await waiting;
        expect(requests).toHaveLength(2);
        expect(disk).toBe(earlier);
        await asks("99");
      });

      it.each(["now", "after it was closed", "after it was closed and opened"])(
        "does not ask about a save that surely failed: told %s",
        async (when) => {
          const { document, save, ends } = await slow("fails");
          await document.close();
          let next = await open("ask", save);
          await run(next, enter("B14", "8"));
          if (when !== "now") await next.close();
          if (when === "after it was closed and opened") next = await open("ask", save);
          await ends();
          expect(next.snapshot()).toMatchObject({ changed: false });
          await next["keeping"];
          expect(next["draft"].sends ?? []).toEqual([]);
          if (when !== "after it was closed") await next.close();
          await goesOn("99");
          expect(cell("B14")).toContain("<v>8</v>");
        },
      );

      it("does not ask after a quit that was called off, when the save surely failed", async () => {
        const { document, save, ends } = await slow("fails");
        window.dispatchEvent(new Event("scient:quit"));
        await document.close();
        const next = await open("ask", save);
        window.dispatchEvent(new Event("scient:quit"));
        await ends();
        await next.close();
        await goesOn("99");
      });

      it.each(["now", "after it was closed", "after it was closed and opened"])(
        "still protects what was put back: told %s",
        async (when) => {
          const { document, earlier, save, ends } = await slow("is put back");
          await document.close();
          let next = await open("ask", save);
          await next.close();
          if (when !== "after it was closed") next = await open("ask", save);
          await ends();
          if (when === "after it was closed and opened") await next.close();
          if (when !== "now") next = await open("ask", save);
          await next.save();
          expect(next.snapshot()).toMatchObject({ changed: true });
          expect(disk).toBe(earlier);
          await next.close();
          await protects("99");
        },
      );

      it("does not ask after a quit that was called off, when a save of its own surely failed", async () => {
        const { document, ends } = await slow("fails");
        window.dispatchEvent(new Event("scient:quit"));
        await ends();
        await document.close();
        await goesOn("99");
      });

      it("does not ask about a save that surely failed when nothing could be stored", async () => {
        const { document, save, ends } = await slow("fails");
        await document.close();
        const next = await open("ask", save);
        const works = failing(...writes);
        await run(next, enter("B14", "8"));
        await next.close();
        await ends();
        const again = await open("ask", save);
        expect(again.waits).toBe(false);
        expect(again.snapshot()).toMatchObject({ dirty: true, changed: false });
        works();
        await again.save();
        await again.close();
        expect(cell("B14")).toContain("<v>8</v>");
        await quiet("99");
      });

      it("learns how a save ended while it is still being opened", async () => {
        const { document, save, ends } = await slow("fails");
        await document.close();
        const { claim } = sheetDrafts;
        const read = Promise.withResolvers<void>();
        const goes = Promise.withResolvers<void>();
        const spy = vi.spyOn(sheetDrafts, "claim").mockImplementationOnce(async (...input) => {
          const found = await claim(...input);
          read.resolve();
          await goes.promise;
          return found;
        });
        const opening = open("ask", save);
        await read.promise;
        const ended = ends();
        await until(() => expect(document.snapshot().message?.kind).toBe("failed"));
        goes.resolve();
        await ended;
        spy.mockRestore();
        const next = await opening;
        expect(next.snapshot()).toMatchObject({ dirty: true, changed: false });
        await next.close();
        await goesOn("99");
      });

      it("asks when an earlier one of the same edits can still arrive", async () => {
        const resume = Promise.withResolvers<void>();
        let saves = 0;
        const save = async (input: Sent) => {
          const { mutationId } = input;
          saves += 1;
          if (saves === 1) return store(input);
          const message = "no";
          if (saves === 2)
            throw new OfficeSaveError({ message, mutationId, failure: "recovery_required" });
          await resume.promise;
          const publicationOutcome = "unchanged";
          const failure = "operation_failed";
          throw new OfficeSaveError({ message, mutationId, failure, publicationOutcome });
        };
        const { document } = await confirmed(save);
        await document.save();
        const saving = document.save();
        await until(() => expect(saves).toBe(3));
        await document.close();
        const next = await open("ask", save);
        expect(next.waits).toBe(false);
        resume.resolve();
        await saving;
        await next.close();
        await asks("99");
      });

      it("has nothing to ask when all was undone and the file changed", async () => {
        const { document, save, ends } = await slow("arrives");
        await document.close();
        const next = await open("ask", save);
        await run(next, undo);
        disk = new Uint8Array(book({ C3: 55, H20: "a note" }));
        await ends();
        expect(next.snapshot()).toMatchObject({ dirty: false, changed: false });
        expect(next.noticed(await officeRevision(disk))).toBe(true);
        await next.close();
        await quiet("55");
      });

      it("sends the same request again after one that needs recovery, and asks once only", async () => {
        const { document, earlier, save, ends, requests } = await slow("is unclear");
        await document.close();
        const next = await open("ask", save);
        await ends();
        expect(next.snapshot()).toMatchObject({ changed: false, message: { kind: "recovery" } });
        await next.save();
        expect(requests[2]).toBe(requests[1]);
        expect(next.snapshot().changed).toBe(true);
        await next.save();
        expect(disk).toBe(earlier);
        await next.close();
        const kept = await open("keep", save);
        expect(kept.snapshot()).toMatchObject({ dirty: true, changed: false });
        await kept.close();
        await goesOn("99");
      });

      it.each(["arrives", "is lost", "is put back", "is unclear"] as const)(
        "has an undo count against a save that %s",
        async (how) => {
          const { document, save, ends } = await slow(how);
          await document.close();
          const next = await open("ask", save);
          await run(next, undo);
          await ends();
          if (how === "is unclear") expect(next.snapshot().changed).toBe(false);
          await next.save();
          await next.close();
          await quiet("55");
        },
      );

      it("does not bring back what was let go of", async () => {
        const { document, save, ends } = await slow("arrives");
        const outside = new Uint8Array(book({ C3: 55, H20: "a note" }));
        disk = outside;
        await document.close();
        const next = await open("ask", save);
        expect(next.waits).toBe(true);
        await next.close();
        const without = await open("discard", save);
        await run(without, enter("B14", "8"));
        await ends();
        expect(disk).toBe(outside);
        expect(without.snapshot()).toMatchObject({ dirty: true, changed: false });
        await without.save();
        await without.close();
        expect(cell("B14")).toContain("<v>8</v>");
        await quiet("55");
      });

      it.each(["seen while it is under way", "seen later"])(
        "takes note of it in the file: %s",
        async (when) => {
          const { document, earlier, save, ends } = await slow("is lost");
          await document.close();
          const next = await open("ask", save);
          if (when === "seen later") await ends();
          else {
            const done = ends();
            await until(() => expect(cell("C3")).toContain("<v>99</v>"));
            next.noticed(await officeRevision(disk));
            await done;
          }
          next.noticed(await officeRevision(disk));
          await until(() =>
            expect(next.snapshot()).toMatchObject({ dirty: false, message: undefined }),
          );
          // Put back afterwards, it is the file that counts: nothing is newer.
          disk = earlier;
          expect(next.noticed(await officeRevision(disk))).toBe(true);
          await next.close();
          await quiet("55");
        },
      );

      it.each([true, false])(
        "goes by the second request when the first is found to have arrived: seen on opening %s",
        async (seen) => {
          // Keep went on without knowing of 99, which arrives after all. Then 77 is saved.
          const resume = Promise.withResolvers<void>();
          let saves = 0;
          let late!: Sent;
          const answers = new Map<string, string>();
          const save = async (input: Sent) => {
            const { mutationId } = input;
            saves += 1;
            if (saves === 2) {
              late = input;
              throw new TypeError("offline");
            }
            const conflict = async () =>
              new OfficeSaveError({
                message: "no",
                mutationId,
                failure: "revision_conflict",
                currentRevision: await officeRevision(disk),
              });
            const known = answers.get(mutationId);
            if (known && known !== (await officeRevision(disk))) throw await conflict();
            if (saves === 3) await resume.promise;
            const before = disk;
            const { revision } = await store(input);
            answers.set(mutationId, revision);
            if (saves < 4) return { mutationId, revision };
            // The second is put back to what the first left.
            disk = before;
            throw new TypeError("offline");
          };
          const { document, earlier } = await confirmed(save);
          await document.save();
          await document.close();
          const chosen = await open("keep", save);
          await run(chosen, enter("C3", "77"));
          const saving = chosen.save();
          await until(() => expect(saves).toBe(3));
          await store(late);
          const first = disk;
          await chosen.close();
          if (!seen) disk = earlier;
          const next = await open("ask", save);
          disk = first;
          resume.resolve();
          await saving;
          expect(saves).toBe(4);
          expect(next.snapshot()).toMatchObject({ dirty: true, changed: false });
          await next.save();
          expect(cell("C3")).toContain("<v>99</v>");
          expect(next.snapshot()).toMatchObject({ dirty: true, changed: true });
          await next.close();
        },
      );
    });

    describe("with edits kept after a session that was cut off", () => {
      it.each([false, true])(
        "goes on with a save that may still arrive, and has more than was stored: seen %s",
        async (seen) => {
          const { save, arrives } = sending();
          const { document, works } = await behind(save);
          await document.save();
          stops(document);
          works();
          await asks("55");
          const kept = await restarted("keep");
          expect(kept.snapshot()).toMatchObject({ dirty: true, changed: false });
          await run(kept, enter("B14", "8"));
          await kept["keeping"];
          await arrives();
          if (seen) expect(kept.noticed(await officeRevision(disk))).toBe(true);
          await kept.close();
          const later = await restarted();
          expect(later.waits).toBe(false);
          expect(later.snapshot()).toMatchObject({ dirty: true, message: undefined });
          await later.save();
          await later.close();
          expect(cell("B14")).toContain("<v>8</v>");
          await quiet("99");
        },
      );

      it("can still undo each of them, also against a save that arrives later", async () => {
        fresh();
        const { save, arrives } = sending();
        const document = await open("ask", save);
        await run(document, enter("C3", "55"));
        await run(document, enter("C3", "99"));
        await document.save();
        await document["keeping"];
        stops(document);
        await asks("99");
        const kept = await restarted("keep");
        expect(kept.snapshot()).toMatchObject({ canUndo: true });
        await run(kept, undo);
        await kept.close();
        await arrives();
        expect(cell("C3")).toContain("<v>99</v>");
        const later = await restarted();
        expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
        await later.save();
        await later.close();
        await quiet("55");
      });
    });

    it("still has an edit made after the last save that was confirmed", async () => {
      const { document, works } = await twice();
      await document.close();
      quits(document);
      works();
      const later = await restarted();
      expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
      await later.save();
      await later.close();
      expect(cell("C3")).toContain("<v>99</v>");
    });

    it.each([
      ["arrived", true],
      ["did not arrive", false],
    ])("knows an undo after a save without a clear answer that %s", async (_, arrived) => {
      fresh();
      const document = await open("ask", async (input) => {
        if (arrived) await store(input);
        const { mutationId } = input;
        throw new OfficeSaveError({ message: "?", mutationId, failure: "recovery_required" });
      });
      await run(document, enter("C3", "99"));
      await document.save();
      expect(document.snapshot().message?.kind).toBe("recovery");
      await run(document, undo);
      await document["keeping"];
      await document.close();
      const later = await restarted();
      expect(later.snapshot()).toMatchObject({ dirty: arrived, changed: false });
      await later.save();
      await later.close();
      await quiet("10");
    });

    it("still has edits made after such a save", async () => {
      const { document, works } = await behind();
      await document.save();
      works();
      await run(document, enter("B14", "8"));
      await document["keeping"];
      expect(document.snapshot()).toMatchObject({ unkept: false, message: undefined });
      quits(document);
      const later = await restarted();
      expect(later.snapshot()).toMatchObject({ dirty: true, changed: false });
      await later.save();
      await later.close();
      expect(cell("C3")).toContain("<v>99</v>");
      expect(cell("B14")).toContain("<v>8</v>");
    });

    it("does not offer what was discarded or undone", async () => {
      fresh();
      await leave([enter("C3", "99")], book({ H20: "a note" }));
      let works = failing("remove");
      const document = await open("discard");
      await run(document, enter("B14", "8"));
      await run(document, undo);
      await document.close();
      works();
      await quiet("10");

      // A later save that fails does not bring it back.
      name++;
      disk = new Uint8Array(book());
      await leave([enter("C3", "99")], book({ H20: "a note" }));
      works = failing("begin", "append", "update", "remove");
      const other = await open("discard", () => Promise.reject(new TypeError("offline")));
      await run(other, enter("B14", "8"));
      await other.save();
      expect(other.snapshot().message?.kind).toBe("unconfirmed");
      await other.close();
      works();
      await quiet("10");

      const undone = await behind();
      await run(undone.document, undo, undo);
      await undone.document.close();
      undone.works();
      await quiet("10");
    });

    it("says so when nothing on this computer can be written, and loses neither version", async () => {
      const { document, works } = await behind();
      const { setItem } = localStorage;
      localStorage.setItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
      await document.save();
      const { message } = document.snapshot();
      expect(message).toEqual({ kind: "leftover" });
      expect(sheetMessage(message!, mSource).label).toBe(
        "The file is saved. Scient may offer an older draft of it later.",
      );
      stops(document);
      works();
      localStorage.setItem = setItem;
      const saved = disk;
      const asked = await restarted();
      expect(asked.waits).toBe(true);
      expect(cell("C3", 1, await asked.mine())).toContain("<v>55</v>");
      await asked.close();
      const kept = await restarted("keep");
      expect(kept.snapshot().message).toMatchObject({ kind: "clashes", cells: ["Data!C3"] });
      expect(disk).toBe(saved);
      // One undo, and the workbook is what was saved.
      await run(kept, undo);
      expect(kept.snapshot().dirty).toBe(false);
      await kept.close();
      expect(disk).toBe(saved);
      await quiet("99");
    });

    describe("and the store does not answer", () => {
      /** Connections that are opened while it hangs come through only once `answers` is called. */
      const hanging = async () => {
        const Next = await nextDocument();
        const real = indexedDB.open.bind(indexedDB);
        const late: (() => void)[] = [];
        let hangs = false;
        let drop = () => {};
        vi.spyOn(indexedDB, "open").mockImplementation((...input) => {
          const request = real(...input);
          const listen = request.addEventListener.bind(request);
          request.addEventListener = (type: string, listener: any) =>
            listen(type, (event) => {
              if (type !== "success") return listener(event);
              const { result } = request;
              const on = result.addEventListener.bind(result);
              result.addEventListener = (kind: string, closed: any) => {
                if (kind === "close") drop = closed;
                on(kind, closed);
              };
              if (hangs) late.push(() => listener(event));
              else listener(event);
            });
          return request;
        });
        return {
          Next,
          hang: () => {
            hangs = true;
            drop();
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          },
          answers: () => {
            vi.useRealTimers();
            hangs = false;
            for (const answer of late) answer();
          },
        };
      };
      const within = async <T>(work: Promise<T>, most: number): Promise<T> => {
        let done = false;
        void work.finally(() => (done = true));
        let spent = 0;
        await vi.waitFor(
          () => {
            // Only what waits for the clock counts, not how slow the computer is.
            if (!done && vi.getTimerCount() > 0) {
              vi.advanceTimersByTime(100);
              spent += 100;
            }
            expect(done).toBe(true);
          },
          { interval: 1, timeout: 10_000 },
        );
        expect(spent).toBeLessThan(most);
        return work;
      };

      it("opens and saves all the same, and leaves alone what it could not read", async () => {
        fresh();
        const first = await open();
        await run(first, enter("C3", "55"));
        await first.close();
        const { Next, hang, answers } = await hanging();
        hang();
        const document = await within(open("ask", store, Next), 6_500);
        expect(document.snapshot()).toMatchObject({ mode: "editing", message: { kind: "unread" } });
        await run(document, enter("B14", "8"));
        await within(document["keeping"], 3_000);
        expect(document.snapshot()).toMatchObject({ unkept: true, message: { kind: "unkept" } });
        await within(document.save(), 6_500);
        expect(document.snapshot().dirty).toBe(false);
        await within(document.close(), 6_500);
        answers();
        expect(cell("B14")).toContain("<v>8</v>");
        const later = await restarted();
        expect(later.waits).toBe(true);
        expect(cell("C3", 1, await later.mine())).toContain("<v>55</v>");
        await later.close();
      });

      it("does not let it change anything later on", async () => {
        fresh();
        const { Next, hang, answers } = await hanging();
        const document = await open("ask", store, Next);
        await run(document, enter("C3", "55"));
        await document["keeping"];
        hang();
        await run(document, enter("C3", "99"));
        await within(document["keeping"], 6_500);
        expect(document.snapshot()).toMatchObject({ unkept: true, message: { kind: "unkept" } });
        await within(document.save(), 6_500);
        expect(document.snapshot()).toMatchObject({ dirty: false, message: undefined });
        await within(document.close(), 6_500);
        answers();
        const { draft } = await sheetDrafts.claim(document["key"], document["owner"]);
        expect(draft?.commands).toEqual([enter("C3", "55")]);
        expect(draft?.state.saved).toBe(0);
        await quiet("99");
      });
    });
  });

  describe("when they could not be stored, but were saved", () => {
    const outside = { A1: "Mass (g)", C3: 77 };
    const unstored = async (save?: typeof saveOfficeFile) => {
      disk = new Uint8Array(book());
      await leave([enter("C3", "99")], book(outside));
      const failing = vi
        .spyOn(sheetDrafts, "begin")
        .mockRejectedValue(new DOMException("full", "QuotaExceededError"));
      return { document: await open("keep", save), failing };
    };
    /** The file changes again after the save. None of what was saved may be offered once more. */
    const settled = async () => {
      expect(cell("C3")).toContain("<v>99</v>");
      disk = new Uint8Array(book({ ...outside, C3: 84 }));
      const later = await open();
      expect(later.waits).toBe(false);
      expect(later.snapshot()).toMatchObject({ dirty: false, changed: false });
      await later.close();
    };

    it("does not offer them again, whether or not storing works by then", async () => {
      for (const works of [true, false]) {
        name++;
        const { document, failing } = await unstored();
        if (works) failing.mockRestore();
        await document.save();
        expect(document.snapshot()).toMatchObject({ dirty: false, message: undefined });
        await document.close();
        failing.mockRestore();
        await settled();
      }
    });

    it("tries again on closing when the old draft could not be removed", async () => {
      const { document, failing } = await unstored();
      const removing = vi.spyOn(sheetDrafts, "remove").mockRejectedValueOnce(new Error("busy"));
      await document.save();
      expect(document.snapshot()).toMatchObject({ dirty: false, message: undefined });
      await document.close();
      removing.mockRestore();
      failing.mockRestore();
      await settled();
    });

    it("keeps the earlier draft as long as no save is confirmed", async () => {
      const { document, failing } = await unstored(() => Promise.reject(new TypeError("offline")));
      const removing = vi.spyOn(sheetDrafts, "remove");
      await document.save();
      expect(document.snapshot().message?.kind).toBe("unconfirmed");
      await document.close();
      expect(removing).not.toHaveBeenCalled();
      removing.mockRestore();
      failing.mockRestore();
      expect(cell("C3")).toContain("<v>77</v>");
      const asked = await open();
      expect(asked.waits).toBe(true);
      await asked.close();
      const again = await open("keep");
      expect(again.snapshot()).toMatchObject({ dirty: true, changed: false });
      await again.save();
      await again.close();
      expect(cell("C3")).toContain("<v>99</v>");
    });

    it("knows a save whose answer was lost, once it could be stored before sending", async () => {
      const { document, failing } = await unstored(async (input) => {
        await store(input);
        throw new TypeError("connection lost");
      });
      failing.mockRestore();
      await document.save();
      expect(document.snapshot().message?.kind).toBe("unconfirmed");
      await document.close();
      const again = await open();
      expect(again.waits).toBe(false);
      expect(again.snapshot()).toMatchObject({ dirty: false, changed: false });
      await again.close();
      await settled();
    });

    it("sends the same save again after a lost answer, and forgets the old draft then", async () => {
      let lost = true;
      const { document, failing } = await unstored(async (input) => {
        const saved = await store(input);
        if (!lost) return saved;
        lost = false;
        throw new TypeError("connection lost");
      });
      await document.save();
      await document.save();
      expect(document.snapshot()).toMatchObject({ dirty: false, message: undefined });
      await document.close();
      failing.mockRestore();
      await settled();
    });

    it("keeps what was entered during the save, and only that", async () => {
      let document: SheetDocument;
      const made = await unstored(async (input) => {
        await run(document, enter("B14", "8"));
        made.failing.mockRestore();
        return store(input);
      });
      document = made.document;
      await document.save();
      expect(document.snapshot()).toMatchObject({ dirty: true });
      await document.close();
      expect(cell("C3")).toContain("<v>99</v>");
      expect(cell("B14")).not.toContain("<v>8</v>");
      const again = await open();
      expect(again.waits).toBe(false);
      expect(again.snapshot()).toMatchObject({ dirty: true, changed: false, message: undefined });
      await again.save();
      await again.close();
      expect(cell("C3")).toContain("<v>99</v>");
      expect(cell("B14")).toContain("<v>8</v>");
    });

    it("does not remove what this window stored of its own, when newer edits do not fit", async () => {
      disk = new Uint8Array(book());
      let document: SheetDocument;
      const failing: { mockRestore(): void }[] = [];
      document = await open("ask", async (input) => {
        await run(document, enter("B14", "8"));
        failing.push(vi.spyOn(sheetDrafts, "append").mockRejectedValueOnce(new Error("full")));
        await run(document, enter("B15", "9"));
        failing.push(vi.spyOn(sheetDrafts, "begin").mockRejectedValue(new Error("full")));
        return store(input);
      });
      await run(document, enter("C3", "99"));
      await document.save();
      expect(document.snapshot()).toMatchObject({ dirty: true, message: { kind: "unkept" } });
      await document.close();
      for (const one of failing) one.mockRestore();
      const again = await open();
      expect(again.snapshot()).toMatchObject({ dirty: true, changed: false });
      await again.save();
      await again.close();
      expect(cell("C3")).toContain("<v>99</v>");
      expect(cell("B14")).toContain("<v>8</v>");
    });

    it("adds nothing to the earlier draft, though it was entered before storing failed", async () => {
      disk = new Uint8Array(book());
      await leave([enter("C3", "99")], book(outside));
      const document = await open("keep");
      await document.close();
      disk = new Uint8Array(book({ ...outside, C3: 84 }));
      let fail = () => {};
      const failing = vi
        .spyOn(sheetDrafts, "begin")
        .mockImplementationOnce(
          () => new Promise((_, reject) => (fail = () => reject(new Error("full")))),
        );
      const opening = open("keep");
      await until(() => expect(failing).toHaveBeenCalled());
      fail();
      const next = await opening;
      failing.mockImplementationOnce(() => Promise.reject(new Error("full")));
      await Promise.all([run(next, enter("B14", "8")), run(next, enter("B15", "9"))]);
      failing.mockRestore();
      // What another window would find if this one stopped now.
      const { draft } = await sheetDrafts.claim(next["key"], "another");
      expect(draft?.state.changed).toBe(true);
      expect(draft?.commands).toMatchObject([{ kind: "put" }]);
      await next.close();
    });

    it("leaves the draft of a later window alone", async () => {
      let answer = () => {};
      const waits = new Promise<void>((resolve) => (answer = resolve));
      const { document, failing } = await unstored(async (input) => {
        const saved = await store(input);
        await waits;
        return saved;
      });
      const saving = document.save();
      await until(() => expect(cell("C3")).toContain("<v>99</v>"));
      await document.close();
      failing.mockRestore();
      const later = await open("discard");
      await run(later, enter("B14", "8"));
      answer();
      await saving;
      await later.close();
      const again = await open();
      expect(again.snapshot()).toMatchObject({ dirty: true, changed: false });
      await again.save();
      await again.close();
      expect(cell("B14")).toContain("<v>8</v>");
    });
  });

  it("still names a changed title when the file changes once more before saving", async () => {
    disk = new Uint8Array(book());
    await leave([enter("C3", "99")], book({ A1: "Mass (g)" }));
    await (await open("keep")).close();
    disk = new Uint8Array(book({ A1: "Mass (g)", C3: 77 }));
    const document = await open();
    expect(document.snapshot()).toMatchObject({ changed: true, message: undefined });
    await document.close();
    const { message } = await keep();
    expect(message).toMatchObject({ kind: "clashes", cells: ["Data!C3"], titles: ["Data!A1"] });
    expect(cell("C3")).toContain("<v>99</v>");
  });

  it("names an entry the workbook did not take before a title that changed", () => {
    const refused = { cell: "B4", reason: "Too much" };
    expect(
      sheetMessage({ kind: "refused", ...refused, more: 0, titles: ["Data!A1"] }, mSource),
    ).toEqual({
      label: "Not entered: B4",
      detail: "Too much. Also changed in the file: Data!A1",
    });
  });

  it("holds a name merged over several rows against each of them", async () => {
    const book = (group: string, merges: readonly string[], more: Changes = {}) =>
      bookOf(
        new Map<string, string | number>([
          ["A1", "ID"],
          ["B1", "Group"],
          ["C1", "Mass"],
          ...[2, 3, 4, 5].flatMap((row): [string, string | number][] => [
            [`A${row}`, `S${row}`],
            [`C${row}`, row],
          ]),
          ["B2", group],
          ["B4", "Treated"],
        ]),
        more,
        merges,
      );
    const groups = ["B2:B3", "B4:B5"];
    for (const [outside, change] of [
      [book("Sham", groups), "B2"],
      [book("Control", ["B4:B5"]), "B2"],
    ] as const) {
      name++;
      disk = new Uint8Array(book("Control", groups));
      await leave([enter("C3", "99")], outside);
      await unplaced(["Data!C3"], [["C3", "<v>99</v>"]], [`Data!${change}`]);
    }
    for (const outside of [
      book("Control", ["B2:B3"]),
      book("Control", [...groups, "D2:D4"], { D2: "checked" }),
    ]) {
      name++;
      disk = new Uint8Array(book("Control", groups));
      await leave([enter("C3", "99")], outside);
      await keep();
      expect(cell("C3")).toContain("<v>99</v>");
    }
  });

  it("does not take a column's text mark under another merged heading", async () => {
    const mark: SheetCommand = { kind: "markText", sheet: 0, col: 2 };
    disk = new Uint8Array(spans());
    await leave([mark], spans({ A1: "Mass (g)" }));
    await unplaced(["Data!C1"], []);
    name++;
    disk = new Uint8Array(spans());
    await leave([mark], spans({ D4: 50 }));
    await keep();
    expect(format("C400")).toBe("49");
  });

  it("knows years in a second row of headings, words over several columns, and a heading by its style", async () => {
    const heads = (over: string, first: number) =>
      makeWorkbook({
        Data: sheetOf([
          [textCell("A1", "ID"), textCell("B1", over)],
          [numberCell("B2", first), numberCell("C2", 2026)],
          [textCell("A3", "S1"), numberCell("B3", 10), numberCell("C3", 11)],
          [textCell("A4", "S2"), numberCell("B4", 12), numberCell("C4", 13)],
        ]),
      });
    disk = new Uint8Array(heads("Mass", 2025));
    await leave([enter("B4", "99")], heads("Mass", 2024));
    await unplaced(["Data!B4"], [["B4", "<v>99</v>"]], ["Data!B2"]);
    name++;
    disk = new Uint8Array(heads("Mass", 2025));
    await leave([enter("C4", "99")], heads("Volume", 2025));
    await unplaced(["Data!C4"], [["C4", "<v>99</v>"]], ["Data!B1"]);

    const styled = (dose: number, second: number) =>
      makeWorkbook({
        Data: sheetOf([
          [textCell("A1", "ID", 3), textCell("B1", "Mass", 3)],
          [textCell("A2", "dose", 3), numberCell("B2", dose, 3)],
          [textCell("A3", "S1"), numberCell("B3", second)],
          [textCell("A4", "S2"), numberCell("B4", 12)],
          [textCell("A5", "S3"), numberCell("B5", 13)],
        ]),
      });
    name++;
    disk = new Uint8Array(styled(5, 10));
    await leave([enter("B4", "99")], styled(50, 10));
    await unplaced(["Data!B4"], [["B4", "<v>99</v>"]], ["Data!B2"]);
    name++;
    disk = new Uint8Array(styled(5, 10));
    await leave([enter("B4", "99")], styled(5, 11));
    await keep();
    expect(cell("B4")).toContain("<v>99</v>");

    // Most of this column is in the style of its top, so that says nothing.
    const plain = (second: number) =>
      makeWorkbook({
        Data: sheetOf([
          [textCell("A1", "ID"), textCell("B1", "Mass")],
          [textCell("A2", "S1"), numberCell("B2", 10)],
          [textCell("A3", "S2"), numberCell("B3", second)],
          [textCell("A4", "S3"), numberCell("B4", 12, 3)],
        ]),
      });
    name++;
    disk = new Uint8Array(plain(11));
    await leave([enter("B4", "99")], plain(55));
    await keep();
    expect(cell("B4")).toContain("<v>99</v>");
    expect(cell("B3")).toContain("<v>55</v>");
  });

  it("does not put them in another column after columns moved", async () => {
    const wide = (a: string, b: string) =>
      makeWorkbook({
        Data: sheetOf([
          [textCell("A1", "ID"), textCell("B1", a), textCell("C1", b)],
          [textCell("A2", "S1"), numberCell("B2", 1), numberCell("C2", 1)],
        ]),
      });
    disk = new Uint8Array(wide("Left", "Right"));
    await leave([enter("B2", "7")], wide("Right", "Left"));
    await unplaced(["Data!B2"], [["B2", "<v>7</v>"]]);
  });

  it("does not take a formula to cells that hold other data now", async () => {
    const both = (rows: string) =>
      makeWorkbook({ Sums: sheetOf([[textCell("A1", "First mass")]]), Data: rows });
    disk = new Uint8Array(both(start));
    await leave([enter("B1", "=Data!C2")], both(subjects(three, two, one)));
    await unplaced(["Sums!B1"], [["B1", "Data!C2"]]);
  });

  const figured = (place: string, formula: string, value: number) =>
    `<c r="${place}"><f>${formula}</f><v>${value}</v></c>`;

  it.each([
    ["IDs!A1+0", undefined, false],
    ["IDs!A1+0", "S1", true],
    ["SUM(IDs!A1:A2)", undefined, false],
    ["SUM(IDs!A1:A2)", "S1", true],
  ])("a number that %s comes to may be what the row is about, beside %s", async (is, id, fits) => {
    const book = (number: number) =>
      makeWorkbook({
        Data: sheetOf([
          [textCell("A1", "Sample"), textCell("B1", "Name"), textCell("C1", "Mass")],
          [
            figured("A2", is, number),
            ...(id === undefined ? [] : [textCell("B2", id)]),
            numberCell("C2", 10),
          ],
        ]),
        IDs: sheetOf([[numberCell("A1", number)]]),
      });
    disk = new Uint8Array(book(1));
    await leave([enter("C2", "99")], book(2));
    if (!fits) return unplaced(["Data!C2"], [["C2", "<v>99</v>"]], ["Data!A2"]);
    expect((await keep()).message).toBeUndefined();
    expect(cell("C2")).toContain("<v>99</v>");
  });

  it("does not trust a heading that is a number a formula comes to", async () => {
    const weeks = (first: number) =>
      makeWorkbook({
        Data: sheetOf([
          [textCell("A1", "ID"), numberCell("B1", 5), figured("C1", "Start!A1+7", first + 7)],
          [textCell("A2", "S1"), numberCell("B2", 10), numberCell("C2", 11)],
        ]),
        Start: sheetOf([[numberCell("A1", first)]]),
      });
    disk = new Uint8Array(weeks(1));
    await leave([enter("C2", "99")], weeks(8));
    await unplaced(["Data!C2"], [["C2", "<v>99</v>"]], ["Data!C1"]);
  });

  /** The test workbook's 0.00 format, with a unit in it. */
  const unit = (pattern: string, bytes: Uint8Array) => {
    const parts = unzipSync(bytes);
    const styles = strFromU8(parts["xl/styles.xml"]!).replace(
      "mm/dd/yyyy",
      pattern.replaceAll('"', "&quot;"),
    );
    return zipSync({ ...parts, "xl/styles.xml": strToU8(styles) });
  };
  it.each([
    ["a heading", '"Mass (mg)"', '"Mass (g)"', "B1", true],
    ["the values above", '0.0 "mg"', '0.0 "g"', "B2", true],
    ["the values above, now with more digits", '0.0 "mg"', '0.00 "mg"', "B2", false],
  ])("sees a unit that is only in the format of %s", async (_, was, is, at, stops) => {
    const book = (pattern: string) =>
      unit(
        pattern,
        makeWorkbook({
          Data: sheetOf([
            [textCell("A1", "ID"), at === "B1" ? numberCell("B1", 1, 5) : textCell("B1", "Mass")],
            [textCell("A2", "S1"), numberCell("B2", 10, at === "B2" ? 5 : 0)],
          ]),
        }),
      );
    disk = new Uint8Array(book(was));
    await leave([enter("A3", "S2"), enter("B3", "99")], book(is));
    if (stops) return unplaced(["Data!B3"], [["B3", "<v>99</v>"]], [`Data!${at}`]);
    expect((await keep()).message).toBeUndefined();
    expect(cell("B3")).toContain("<v>99</v>");
  });

  describe("with a formula", () => {
    const names = (ref: string) =>
      `<definedNames><definedName name="Factor">${ref}</definedName><definedName name="P0">${ref}</definedName></definedNames>`;
    const book = (rows: string, factor = "Data!$C$2") =>
      makeWorkbook(
        { Sums: sheetOf([[textCell("A1", "First mass")]]), Data: rows },
        { names: names(factor) },
      );
    const grown = subjects(one, two, three, ["S4", "yes", 40]);
    const [again, other] = [["S1", "yes", 12] as const, ["S9", "yes", 10] as const];

    it.each<[string, string, Uint8Array]>([
      ["a name that stands for another cell", "=Factor*2", book(start, "Data!$C$3")],
      ["a name that looks like a cell and holds another number", "=P0*2", book(start, "7")],
      ["a row that is about another sample", "=Data!C2*2", book(subjects(other, two, three))],
      [
        "rows of which one is another sample's",
        "=AVERAGE(Data!C2:C3)",
        book(subjects(other, two, three)),
      ],
      ["a name for a row that is another sample's", "=Factor*2", book(subjects(other, two, three))],
      [
        "a column with another heading",
        "=SUM(Data!C2:C4)",
        book(start.replace(">Mass<", ">Dose<")),
      ],
      [
        "a whole column with another heading",
        "=SUM(Data!C:C)",
        book(start.replace(">Mass<", ">Dose<")),
      ],
      ["cells it only names while calculating", '=SUM(INDIRECT("Data!C"&2))', book(grown)],
      [
        "a cell named in a text that is another sample's",
        '=SUM(INDIRECT("Data!C2"))',
        book(subjects(other, two, three)),
      ],
    ])("does not take it to %s", async (_, formula, outside) => {
      disk = new Uint8Array(book(start));
      await leave([enter("B1", formula)], outside);
      await unplaced(["Sums!B1"], [["B1", "<f>"]]);
    });

    it.each<[string, string, Uint8Array]>([
      ["was measured again", "=Data!C2*2", book(subjects(again, two, three))],
      ["is one of a list that grew", "=SUM(Data!C:C)+Factor", book(grown)],
      ["has another state now", "=SUM(Data!C2:C4)", book(subjects(again, two, three))],
    ])("takes it along when what it uses %s", async (_, formula, outside) => {
      disk = new Uint8Array(book(start));
      await leave([enter("B1", formula)], outside);
      expect((await keep()).message).toBeUndefined();
      expect(cell("B1")).toContain("<f>");
    });

    it("does not take it to a table of another size", async () => {
      const table = (rows: number) =>
        makeWorkbook(
          { Sums: sheetOf([[textCell("A1", "Sum")]]), Data: start },
          {
            parts: {
              "xl/worksheets/_rels/sheet2.xml.rels":
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>',
              "xl/tables/table1.xml": `<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Results" displayName="Results" ref="A1:C${rows}"><tableColumns count="3"><tableColumn id="1" name="ID"/><tableColumn id="2" name="State"/><tableColumn id="3" name="Mass"/></tableColumns></table>`,
            },
          },
        );
      disk = new Uint8Array(table(3));
      await leave([enter("B1", "=SUM(Results[Mass])")], table(4));
      await unplaced(["Sums!B1"], [["B1", "Results[Mass]"]]);
    });
  });

  it("keeps the day someone entered, whatever format the cells around it have now", async () => {
    const dates = (style: number) =>
      makeWorkbook({
        Data: sheetOf([
          [textCell("A1", "Day"), textCell("B1", "n")],
          [numberCell("A2", 46106, style), numberCell("B2", 1)],
        ]),
      });
    disk = new Uint8Array(dates(2));
    await leave([enter("A3", "3/4/2026")], dates(5));
    const state = await keep();
    expect(cell("A3")).toContain("<v>46115</v>");
    expect(format("A3")).toBe("dd/mm/yyyy");
    expect(format("A2")).toBe("mm/dd/yyyy");
    expect(state.message).toBeUndefined();
  });

  it("keeps what was copied, not what its source holds now", async () => {
    const ids = (id: string) =>
      makeWorkbook({
        Data: sheetOf([[textCell("A1", id)], [textCell("A2", "other")]]),
      });
    disk = new Uint8Array(ids("00012"));
    const copy: SheetCommand = {
      kind: "copy",
      from: { sheet: 0, box: box("A1:A1") },
      sheet: 0,
      to: box("B2:B2"),
    };
    await leave([copy], ids("00789"));
    await keep();
    expect(cell("A1")).toContain(">00789<");
    expect(cell("B2")).toContain(">00012<");
  });

  it("compares every cell, however many there are", async () => {
    for (const count of [19_999, 20_000]) {
      name++;
      const book = (a: number) => makeWorkbook({ Data: sheetOf([[numberCell("A1", a)]]) });
      disk = new Uint8Array(book(1));
      const rows = Array.from({ length: count }, () => ["2"]);
      await leave([{ kind: "paste", sheet: 0, at: at("B1"), rows }, enter("A1", "7")], book(888));
      const state = await keep();
      expect(cell("A1")).toContain("<v>888</v>");
      const { message } = state;
      if (message?.kind !== "unplaced") throw new Error("They were placed");
      expect(message.cells).toHaveLength(count);
      expect(message.cells[0]).toBe("Data!A1");
      expect(message.changed).toEqual(["Data!A1"]);
      expect(sheetMessage(message, mSource).label).toBe(
        "Your edits no longer fit the file. It changed at Data!A1",
      );
    }
  });

  it("keeps them again when the file changes once more", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: start }));
    await leave(
      [enter("B3", "no")],
      makeWorkbook({ Data: subjects(["S1", "yes", 12], two, three) }),
    );
    const document = await open("keep");
    await run(document, enter("A5", "S4"));
    await document.close();
    disk = new Uint8Array(makeWorkbook({ Data: subjects(["S1", "yes", 13], two, three) }));
    await keep();
    expect(cell("C2")).toContain("<v>13</v>");
    expect(cell("B3")).toContain(">no<");
    expect(cell("A5")).toContain(">S4<");
  });

  it("takes a column's text mark and a copied look along, and a formula to a sheet that only grew", async () => {
    const both = (rows: string) =>
      makeWorkbook({
        Sums: sheetOf([[textCell("A1", "Sum"), numberCell("C1", 0.5, 3)], [numberCell("A2", 4)]]),
        Data: rows,
      });
    disk = new Uint8Array(both(start));
    const copy: SheetCommand = {
      kind: "copy",
      from: { sheet: 0, box: box("C1:C1") },
      sheet: 0,
      to: box("D1:D1"),
    };
    await leave(
      [
        { kind: "markText", sheet: 0, col: 1 },
        enter("B3", "0012"),
        enter("B5", "77"),
        copy,
        enter("E1", "=SUM(Data!C2:C4)"),
      ],
      both(subjects(one, two, three, ["S4", "yes", 40])),
    );
    await keep();
    expect(cell("B5")).toContain(">77</t>");
    expect(format("B5")).toBe("49");
    expect(format("B400")).toBe("49");
    expect(cell("D1")).toContain("<v>0.5</v>");
    for (const place of ["C1", "D1"]) {
      expect(style(place)).toContain('fontId="1"');
      expect(format(place)).toBe("2");
    }
    expect(cell("E1")).toContain("<f>SUM(Data!C2:C4)</f><v>60</v>");
    expect(cell("A5", 2)).toContain(">S4<");
  });

  it("does not bring back words in several fonts as plain ones", async () => {
    const words = `<c r="A1" t="inlineStr"><is><r><t>H</t></r><r><rPr><vertAlign val="subscript"/></rPr><t>2</t></r><r><t>O</t></r></is></c>`;
    disk = new Uint8Array(makeWorkbook({ Data: sheetOf([[words, textCell("B1", "x")]]) }));
    const document = await open();
    await run(document, enter("A1", "water"));
    await document.save();
    await run(document, undo);
    await document.close();
    disk = new Uint8Array(
      makeWorkbook({
        Data: sheetOf([[textCell("A1", "water"), textCell("B1", "x")], [numberCell("A2", 1)]]),
      }),
    );
    await unplaced(["Data!A1"], [["A1", "subscript"]]);
  });

  it("does not take a day to a workbook that counts days from another year", async () => {
    const counted = (properties: string) =>
      makeWorkbook({ Data: sheetOf([[textCell("A1", "Day")]]) }, { properties });
    disk = new Uint8Array(counted(""));
    await leave([enter("A2", "2026-03-04")], counted(`<workbookPr date1904="1"/>`));
    await unplaced(["Data"], [["A2", "<v>46085</v>"]]);
  });

  it("is not held up by an entry the workbook never took", async () => {
    const limited = (first: number) =>
      makeWorkbook({
        Data: sheetOf(
          [
            [textCell("A1", "ID"), textCell("B1", "n")],
            [textCell("A2", "S1"), numberCell("B2", first)],
          ],
          `<dataValidations count="1"><dataValidation type="whole" allowBlank="1" showErrorMessage="1" sqref="B2:B100"><formula1>0</formula1><formula2>120</formula2></dataValidation></dataValidations>`,
        ),
      });
    disk = new Uint8Array(limited(5));
    const document = await open();
    await run(document, enter("B3", "60"));
    // Still being typed when the file is left, so nobody was told that it is too much.
    const closing = document.close();
    void document.enterLeft({ kind: "enter", sheet: 0, at: at("B4"), text: "500" });
    await closing;
    disk = new Uint8Array(limited(6));
    const state = await keep();
    expect(state.message).toMatchObject({ kind: "refused", cell: "B4" });
    expect(cell("B3")).toContain("<v>60</v>");
    expect(cell("B2")).toContain("<v>6</v>");
    expect(cell("B4")).toBe("");
  });

  it("refuses as a whole what the file no longer allows", async () => {
    const limited = (most: number) =>
      makeWorkbook({
        Data: sheetOf(
          [[textCell("A1", "ID"), textCell("B1", "n")]],
          `<dataValidations count="1"><dataValidation type="whole" allowBlank="1" showErrorMessage="1" sqref="B2:B100"><formula1>0</formula1><formula2>${most}</formula2></dataValidation></dataValidations>`,
        ),
      });
    disk = new Uint8Array(limited(120));
    await leave([enter("B2", "50"), enter("B3", "60")], limited(55));
    await unplaced(["Data!B3"], [["B3", "<v>60</v>"]]);
  });
});

describe("cells next to others", () => {
  it("another date chosen for some leaves an identifier between them", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: sheetOf([[textCell("H1", "x")]]) }));
    const document = await open();
    const rows = [["3/4/2026"], ["00123"], ["5/6/2026"]];
    await run(document, { kind: "paste", sheet: 0, at: at("A1"), rows });
    const note = document
      .snapshot()
      .notes?.list.find((one) => one.as === "date" && one.others.length > 0);
    if (!note) throw new Error("no note");
    const { boxes, others } = note;
    await run(document, { kind: "choose", sheet: 0, boxes, to: others[0]! });
    await document.save();
    expect(cell("A2")).toContain(">00123</t>");
    expect(cell("A1")).toContain("<v>46115</v>");
    expect(cell("A3")).toContain("<v>46178</v>");
    await document.close();
  });

  it("text from elsewhere is not taken for the formula it looks like", async () => {
    disk = new Uint8Array(
      makeWorkbook({
        Data: sheetOf([
          [numberCell("A1", 1), numberCell("B1", 41), `<c r="C1"><f>A1+1</f><v>2</v></c>`],
        ]),
      }),
    );
    const document = await open();
    const mark = document.copying(0, box("C1:C1"));
    expect(await document.source("2", "")).toBeUndefined();
    expect(await document.source("2", "another window")).toBeUndefined();
    expect(await document.source("3", mark)).toBeUndefined();
    expect(await document.source("2", mark)).toMatchObject({
      from: { sheet: 0, box: box("C1:C1") },
    });
    await document.close();
  });
});

describe("typing that was not entered", () => {
  const typed = (cell: string, text: string) => ({
    kind: "enter" as const,
    sheet: 0,
    at: at(cell),
    text,
  });
  /** Closes the window in the middle of a word: nothing gets to run any more. */
  const gone = (document: SheetDocument) => {
    document["unlock"]?.();
    vi.stubGlobal("window", newWindow());
  };

  it.each([
    ["alone", []],
    ["after other edits", [enter("B2", "no")]],
  ])("is there again after Scient closed, %s", async (_, commands) => {
    disk = new Uint8Array(makeWorkbook({ Data: subjects(one, two) }));
    const document = await open();
    await run(document, ...commands);
    document.typed(typed("C2", "4"));
    document.typed(typed("C2", "42"));
    await document["keeping"];
    gone(document);
    const again = await open();
    expect(again.snapshot()).toMatchObject({ dirty: true, canUndo: true, message: undefined });
    await again.save();
    await again.close();
    expect(cell("C2")).toContain("<v>42</v>");
    if (commands.length > 0) expect(cell("B2")).toContain(">no<");
    const last = await open();
    expect(last.snapshot()).toMatchObject({ dirty: false, canUndo: false });
    await last.close();
  });

  it("goes with the edits before it when the file changed too, and with them when they are let go of", async () => {
    for (const how of ["keep", "discard"] as const) {
      name++;
      disk = new Uint8Array(makeWorkbook({ Data: subjects(one, two) }));
      const document = await open();
      await run(document, enter("B2", "no"));
      document.typed(typed("C3", "42"));
      await document["keeping"];
      gone(document);
      disk = new Uint8Array(makeWorkbook({ Data: subjects(one, two, three) }));
      const again = await open(how);
      expect(again.snapshot()).toMatchObject({ dirty: how === "keep", changed: false });
      await again.save();
      await again.close();
      expect(cell("C3")).toContain(how === "keep" ? "<v>42</v>" : "<v>20</v>");
      expect(cell("A4")).toContain(">S3<");
    }
  });

  it("is named, not entered, when the file is another one now or does not take it", async () => {
    const limited = (mass: number) =>
      makeWorkbook({
        Data: `${subjects(["S1", "yes", mass])}<dataValidations count="1"><dataValidation type="whole" operator="lessThan" showErrorMessage="1" sqref="C2"><formula1>50</formula1></dataValidation></dataValidations>`,
      });
    for (const [text, outside] of [
      ["42", limited(11)],
      ["99", limited(10)],
    ] as const) {
      name++;
      disk = new Uint8Array(limited(10));
      const document = await open();
      document.typed(typed("C2", text));
      gone(document);
      disk = new Uint8Array(outside);
      const again = await open();
      const { message, dirty } = again.snapshot();
      expect(dirty).toBe(false);
      expect(message).toMatchObject({ kind: "refused" });
      expect(sheetMessage(message!, mSource).label).toContain("C2");
      await again.close();
      expect((await open()).snapshot().message).toBeUndefined();
    }
  });

  it("is over once it is entered or left", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: subjects(one) }));
    const document = await open();
    document.typed(typed("C2", "42"));
    document.typed(undefined);
    gone(document);
    const again = await open();
    expect(again.snapshot()).toMatchObject({ dirty: false, canUndo: false });
    again.typed(typed("C2", "43"));
    const entered = again.run(typed("C2", "43"));
    again.typed(undefined);
    await entered;
    await again["keeping"];
    await run(again, undo);
    await again.close();
    expect((await open()).snapshot()).toMatchObject({ dirty: false, canUndo: false });
  });
});

describe("steps right after each other", () => {
  it("an undo takes back an edit that is still on its way", async () => {
    disk = new Uint8Array(makeWorkbook({ Data: subjects(one) }));
    const document = await open();
    const edits = [document.run(enter("C2", "42")), document.run(undo)];
    await Promise.all(edits);
    expect(document.snapshot()).toMatchObject({ dirty: false, canUndo: false, canRedo: true });
    // One with nothing to take back is no step.
    const nothing = [document.run(enter("C2", "10")), document.run(undo)];
    await Promise.all(nothing);
    expect(document["commands"]).toHaveLength(2);
    await document.close();
  });

  it("pastes the cells as they were copied, though they were edited since", async () => {
    disk = new Uint8Array(
      makeWorkbook({
        Data: sheetOf([[numberCell("A1", 1.23456, 3), `<c r="B1"><f>A1*2</f><v>2.46912</v></c>`]]),
      }),
    );
    const document = await open();
    const from = { sheet: 0, box: box("A1:B1") };
    const mark = document.copying(0, from.box);
    expect(await document.source("1.23\t2.46912", mark)).toEqual({ from });
    // The same text, but it says something else now.
    await run(document, enter("B1", "=A1+1.23456"), enter("A1", "7"));
    const source = await document.source("1.23\t2.46912", mark);
    expect(source?.was).toHaveLength(2);
    await run(document, { kind: "copy", ...source!, sheet: 0, to: box("A2:B2") });
    await document.save();
    expect(cell("A2")).toContain("<v>1.23456</v>");
    expect(cell("B2")).toContain("<f>A2*2</f>");
    expect(style("A2")).toContain('numFmtId="2" fontId="1"');
    // Kept and carried out again, it is the same.
    await run(document, { kind: "copy", ...source!, sheet: 0, to: box("A3:B3") });
    await document.close();
    const again = await open();
    await again.save();
    await again.close();
    expect(cell("B3")).toContain("<f>A3*2</f>");
  });
});

it("tells on opening that the file has formulas left to Excel", async () => {
  disk = new Uint8Array(
    makeWorkbook({ Data: sheetOf([[textCell("A1", "apple"), textCell("B1", "ap*")]]) }),
  );
  const first = await open();
  await run(first, enter("C1", "=MATCH(B1,A1:A2,0)"));
  await first.save();
  await first.close();
  const again = await open();
  expect(again.snapshot().notes).toMatchObject({
    sheet: 0,
    list: [{ kind: "waiting", label: "Data!C1", cells: 1 }],
  });
  await run(again, enter("B1", "apple"));
  expect(again.snapshot().notes).toBeUndefined();
  await again.save();
  await again.close();
  expect(cell("C1")).toContain("<v>1</v>");
});
