import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Yazl from "yazl";

import { GoogleToolError } from "./GoogleToolError.ts";
import {
  editDoc,
  nameVersion,
  readDoc,
  runMenu,
  writeSheet,
  type GooglePage,
} from "./operations.ts";
import { PAGE_ARGUMENT_BUDGET, pageCall, type PageOperation } from "./pageScripts.ts";

const zip = async (files: Record<string, string>) => {
  const file = new Yazl.ZipFile();
  for (const [name, text] of Object.entries(files)) file.addBuffer(Buffer.from(text), name);
  file.end();
  const chunks: Buffer[] = [];
  for await (const chunk of file.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("base64");
};

const cellXml = (ref: string, value: string) =>
  value.startsWith("=")
    ? `<c r="${ref}"><f>${value.slice(1)}</f><v>0</v></c>`
    : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
const xlsx = (
  rows: ReadonlyArray<ReadonlyArray<string>>,
  sheetExtra = "",
  hidden: ReadonlyArray<number> = [],
) =>
  zip({
    "xl/workbook.xml":
      '<workbook xmlns:r="r"><sheets><sheet name="Data" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows
      .map(
        (line, index) =>
          `<row r="${index + 1}"${hidden.includes(index + 1) ? ' hidden="1"' : ""}>${line
            .map((value, col) =>
              value === "" ? "" : cellXml(`${String.fromCharCode(65 + col)}${index + 1}`, value),
            )
            .join("")}</row>`,
      )
      .join("")}</sheetData>${sheetExtra}</worksheet>`,
  });

const isToolError = Schema.is(GoogleToolError);
const DIE = Symbol("die");

/** A page that answers each operation from a script and records what it was asked. */
const fakePage = (
  answer: (op: PageOperation, args: Record<string, unknown>, calls: number) => unknown,
) => {
  const log: Array<{ op: PageOperation | "press"; args: unknown }> = [];
  const page: GooglePage = {
    call: <A>(op: PageOperation, args?: unknown) =>
      Effect.suspend(() => {
        log.push({ op, args });
        const value = answer(
          op,
          (args ?? {}) as Record<string, unknown>,
          log.filter((entry) => entry.op === op).length,
        );
        return value === DIE
          ? Effect.die(new Error("page crashed"))
          : isToolError(value)
            ? Effect.fail(value)
            : Effect.succeed(value as A);
      }),
    press: (key) => Effect.sync(() => void log.push({ op: "press", args: key })),
    save: (name) => Effect.succeed(`/tmp/${name}`),
    readBackPauseMs: 0,
  };
  const ops = () => log.map((entry) => entry.op).filter((op) => op !== "download");
  return { page, log, ops };
};

const sheetInfo = {
  url: "https://docs.google.com/spreadsheets/d/abc/edit#gid=0",
  title: "Plan - Google Sheets",
  sheet: { active: "Data", selection: "A1" },
};
const filter = '<autoFilter ref="A1:B3"/>';
const write = (values: Record<string, unknown>, extra: object = {}) => ({
  keyColumn: "Key",
  rows: [{ key: "R1", values: values as Record<string, string> }],
  ...extra,
});
/** Answers sheet operations; `downloads` picks the workbook for each export in turn. */
const sheetPage = (
  downloads: (call: number) => string,
  overrides: (op: PageOperation, args: Record<string, unknown>, calls: number) => unknown = () =>
    undefined,
) =>
  fakePage((op, args, calls) => {
    const special = overrides(op, args, calls);
    if (special !== undefined) return special;
    if (op === "info") return sheetInfo;
    if (op === "download") return { bytes: 1, data: downloads(calls) };
    if (op === "filterRead") return [{ column: "B", condition: "", hidden: ["open"] }];
    if (op === "filterCreate") return { unrestored: [] };
    if (op === "scratchClear") return { known: true, left: [] };
    return true;
  });

describe("writeSheet", () => {
  it.effect("dry run plans from a live read, lists new rows in full, and touches nothing", () =>
    Effect.gen(function* () {
      const workbook = yield* Effect.promise(() =>
        xlsx([
          ["Key", "Status", "Len"],
          ["R1", "open", "=LEN(A2)"],
        ]),
      );
      const { page, ops, log } = sheetPage(() => workbook);
      const result = yield* writeSheet(
        page,
        write(
          { Status: "done" },
          {
            dryRun: true,
            addMissing: true,
            rows: [
              { key: "R1", values: { Status: "done" } },
              { key: "R2", values: { Len: null } },
              { key: "R3", values: {} },
            ],
          },
        ),
      );
      expect(result).toMatchObject({
        written: false,
        changes: [{ cell: "B2", before: "open", after: "done" }],
        added: [
          { row: 3, key: "R2", cells: { A3: "R2", C3: null } },
          { row: 4, key: "R3", cells: { A4: "R3", C4: { formula: "=LEN(A4)" } } },
        ],
      });
      expect(ops()).toEqual(["info"]);
      expect(log[1]!.args).toMatchObject({ path: "/spreadsheets/d/abc/export?format=xlsx" });
    }),
  );

  it.effect("turns a filter hiding a target off and back on, checks it, then verifies by key", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "open"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      const after = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "done"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      const { page, log, ops } = sheetPage((call) => (call <= 2 ? before : after));
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result).toMatchObject({ written: true });
      expect(result).not.toHaveProperty("mismatches");
      expect(result).not.toHaveProperty("filterNotRestored");
      expect(ops()).toEqual([
        "info",
        "filterRead",
        "filterRemove",
        "sheetWrite",
        "scratchClear",
        "filterCreate",
        "filterRead",
        "sheetRestoreView",
      ]);
      expect(log.find((entry) => entry.op === "sheetWrite")!.args).toMatchObject({
        sheet: "Data",
        blocks: [{ target: "B2", scratch: "D1" }],
      });
      expect(log.find((entry) => entry.op === "filterCreate")!.args).toMatchObject({
        range: "A1:B3",
        columns: [{ column: "B", hidden: ["open"] }],
      });
    }),
  );

  it.effect("reports filter values that did not come back", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "open"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      const after = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "done"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      const { page } = sheetPage(
        (call) => (call <= 2 ? before : after),
        (op, _args, calls) => (op === "filterRead" && calls === 2 ? [] : undefined),
      );
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result).toMatchObject({ filterNotRestored: ["B: open"] });
    }),
  );

  it.effect("stops before any change when the filter uses a condition", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "5"],
            ["R2", "20"],
          ],
          filter,
          [2],
        ),
      );
      const { page, ops } = sheetPage(
        () => before,
        (op) =>
          op === "filterRead"
            ? [{ column: "B", condition: "Greater than", args: ["10"], hidden: [] }]
            : undefined,
      );
      const result = yield* writeSheet(page, write({ Status: "50" }));
      expect(result).toMatchObject({ written: false });
      expect(result).toMatchObject({
        error: expect.stringMatching(/^Nothing was written.*B: Greater than 10/),
      });
      expect(ops()).not.toContain("filterRemove");
      expect(ops()).not.toContain("sheetWrite");
      expect(ops()).not.toContain("filterCreate");
    }),
  );

  it.effect("splits a long column into calls that fit, and restores the filter", () =>
    Effect.gen(function* () {
      const keys = Array.from({ length: 500 }, (_, i) => `R${i}`);
      const big = '<autoFilter ref="A1:B501"/>';
      const before = yield* Effect.promise(() =>
        xlsx([["Key", "Code"], ...keys.map((key) => [key, "x"])], big, [2]),
      );
      const after = yield* Effect.promise(() =>
        xlsx([["Key", "Code"], ...keys.map((key) => [key, "007"])], big, [2]),
      );
      const { page, log, ops } = sheetPage((call) => (call <= 2 ? before : after));
      const result = yield* writeSheet(page, {
        keyColumn: "Key",
        rows: keys.map((key) => ({ key, values: { Code: "007" } })),
      });
      expect(result).toMatchObject({ written: true });
      const calls = log.filter((entry) => entry.op === "sheetWrite");
      expect(calls.length).toBeGreaterThan(1);
      for (const call of calls)
        expect(JSON.stringify(call.args).length).toBeLessThanOrEqual(PAGE_ARGUMENT_BUDGET);
      expect(ops()).toContain("filterCreate");
    }),
  );

  it.effect("clears the scratch area and restores the filter when a step dies", () =>
    Effect.gen(function* () {
      const workbook = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "open"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      const { page, log, ops } = sheetPage(
        () => workbook,
        (op) => (op === "sheetWrite" ? DIE : undefined),
      );
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result).toMatchObject({ written: false, error: "page crashed" });
      const rest = ops().slice(ops().indexOf("sheetWrite"));
      expect(rest).toEqual([
        "sheetWrite",
        "scratchClear",
        "filterCreate",
        "filterRead",
        "sheetRestoreView",
      ]);
      const sent = log.find((entry) => entry.op === "sheetWrite")!.args as { scratchId: string };
      expect(log.find((entry) => entry.op === "scratchClear")!.args).toEqual({
        scratchId: sent.scratchId,
      });
    }),
  );

  it.effect("does not paste when rows moved while the write was prepared", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "open"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      const sorted = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R2", "x"],
            ["R1", "open"],
          ],
          filter,
          [3],
        ),
      );
      const { page, ops } = sheetPage((call) => (call === 1 ? before : sorted));
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result).toMatchObject({ written: false });
      expect(result).toMatchObject({
        error: expect.stringMatching(/^Nothing was written: the sheet changed/),
      });
      expect(ops()).not.toContain("sheetWrite");
      expect(ops()).toContain("filterCreate");
    }),
  );

  it.effect("checks the written record by key, not by address", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() =>
        xlsx([
          ["Key", "Status"],
          ["R1", "open"],
          ["R2", "x"],
        ]),
      );
      // Someone sorted: B2 holds the value, but it is R2's row now.
      const sorted = yield* Effect.promise(() =>
        xlsx([
          ["Key", "Status"],
          ["R2", "done"],
          ["R1", "open"],
        ]),
      );
      const { page } = sheetPage((call) => (call === 1 ? before : sorted));
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result).toMatchObject({
        written: false,
        mismatches: [{ key: "R1", column: "Status", cell: "B3", expected: "done", actual: "open" }],
      });
    }),
  );

  it.effect("fails the check when the target tab is gone", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() =>
        xlsx([
          ["Key", "Status"],
          ["R1", "open"],
        ]),
      );
      const renamed = yield* Effect.promise(() =>
        xlsx([
          ["Key", "Status"],
          ["R1", "done"],
        ]),
      );
      const { page } = sheetPage(
        (call) => (call === 1 ? before : renamed),
        (op) =>
          op === "info" ? { ...sheetInfo, sheet: { active: "Data", selection: "A1" } } : undefined,
      );
      // The second export has a different tab name.
      const other = yield* Effect.promise(() =>
        zip({
          "xl/workbook.xml":
            '<workbook xmlns:r="r"><sheets><sheet name="Moved" r:id="rId1"/></sheets></workbook>',
          "xl/_rels/workbook.xml.rels":
            '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
          "xl/worksheets/sheet1.xml": "<worksheet><sheetData/></worksheet>",
        }),
      );
      const moved = sheetPage((call) => (call === 1 ? before : other));
      expect(yield* writeSheet(moved.page, write({ Status: "done" }))).toMatchObject({
        written: false,
        problems: ["Tab Data is not in the sheet any more."],
      });
      expect(yield* writeSheet(page, write({ Status: "done" }))).toMatchObject({ written: true });
    }),
  );
});

describe("third review", () => {
  const plain = () =>
    Effect.promise(() =>
      xlsx([
        ["Key", "Status"],
        ["R1", "open"],
      ]),
    );
  const done = () =>
    Effect.promise(() =>
      xlsx([
        ["Key", "Status"],
        ["R1", "done"],
      ]),
    );

  it("the page script parses", () => {
    expect(
      () => new Function(`return ${pageCall("scratchClear", { scratchId: "x" }, 1000)};`),
    ).not.toThrow();
  });

  it.effect("a paste the page refused clears nothing it did not write", () =>
    Effect.gen(function* () {
      const before = yield* plain();
      const { page, log, ops } = sheetPage(
        () => before,
        (op) =>
          op === "sheetWrite"
            ? new GoogleToolError({ message: 'Changed before pasting: A1:B1 reads ["", "Key"]' })
            : undefined,
      );
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result).toMatchObject({
        written: false,
        error: expect.stringMatching(/^Changed before pasting/),
      });
      expect(result).not.toHaveProperty("notRestored");
      // Clearing is the page's: only areas it pasted and that still hold what it pasted.
      for (const entry of log.filter((call) => call.op === "sheetWrite"))
        expect(entry.args).not.toHaveProperty("clear");
      expect(ops().filter((op) => op === "sheetWrite")).toHaveLength(1);
      expect(ops()).toContain("scratchClear");
    }),
  );

  it.effect("reports scratch cells it left because they changed or could not be checked", () =>
    Effect.gen(function* () {
      const before = yield* plain();
      const after = yield* done();
      const changed = sheetPage(
        (call) => (call === 1 ? before : after),
        (op) =>
          op === "scratchClear"
            ? { known: true, left: ["D1 (its contents changed after the paste)"] }
            : undefined,
      );
      expect(yield* writeSheet(changed.page, write({ Status: "done" }))).toMatchObject({
        written: false,
        notRestored: ["Clearing the scratch area: left D1 (its contents changed after the paste)"],
      });
      const lost = sheetPage(
        (call) => (call === 1 ? before : after),
        (op) => (op === "scratchClear" ? { known: false, left: [] } : undefined),
      );
      expect(yield* writeSheet(lost.page, write({ Status: "done" }))).toMatchObject({
        written: false,
        notRestored: [expect.stringMatching(/^Clearing the scratch area: .*D1/)],
      });
    }),
  );

  it.effect("reports a selection it could not put back without failing a verified write", () =>
    Effect.gen(function* () {
      const before = yield* plain();
      const after = yield* done();
      const { page } = sheetPage(
        (call) => (call === 1 ? before : after),
        (op) =>
          op === "sheetRestoreView" ? new GoogleToolError({ message: "tab closed" }) : undefined,
      );
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result).toMatchObject({
        written: true,
        viewNotRestored: expect.stringMatching(/A1 on tab Data.*tab closed/),
      });
      expect(result).not.toHaveProperty("notRestored");
    }),
  );

  it.effect("keeps cleanup failures when the read-back fails", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "open"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      const { page } = sheetPage(
        () => before,
        (op, _args, calls) =>
          op === "download" && calls > 2
            ? new GoogleToolError({ message: "export answered 500" })
            : op === "filterCreate"
              ? new GoogleToolError({ message: "menu missing" })
              : undefined,
      );
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result).toMatchObject({
        written: false,
        notRestored: [
          "Restoring the filter: menu missing",
          "Check the filter on A1:B3 and reapply the original hidden values.",
        ],
        filterNotRestored: ["B: open"],
        readBackError: expect.stringMatching(/export answered 500/),
      });
    }),
  );
});

const docInfo = {
  url: "https://docs.google.com/document/d/doc1/edit?tab=t.0",
  title: "Notes - Google Docs",
};
const docx = (
  paragraphs: string,
  comments: ReadonlyArray<{
    id: number;
    text: string;
    date: string;
    para: string;
    parent?: string;
  }>,
) =>
  zip({
    "word/document.xml": `<w:document><w:body>${paragraphs}</w:body></w:document>`,
    "word/comments.xml": `<w:comments>${comments
      .map(
        (comment) =>
          `<w:comment w:id="${comment.id}" w:author="Ann" w:date="${comment.date}"><w:p w14:paraId="${comment.para}"><w:r><w:t>${comment.text}</w:t></w:r></w:p></w:comment>`,
      )
      .join("")}</w:comments>`,
    "word/commentsExtended.xml": `<w15:commentsEx>${comments
      .map(
        (comment) =>
          `<w15:commentEx w15:paraId="${comment.para}"${comment.parent ? ` w15:paraIdParent="${comment.parent}"` : ""}/>`,
      )
      .join("")}</w15:commentsEx>`,
  });
const text64 = (text: string) => Buffer.from(text).toString("base64");
const docPage = (
  answer: (op: PageOperation, args: Record<string, unknown>, calls: number) => unknown,
) =>
  fakePage((op, args, calls) => {
    const special = answer(op, args, calls);
    if (special !== undefined) return special;
    if (op === "info") return docInfo;
    if (op === "docFind") return { count: 1, current: 1 };
    if (op === "docReplace") return { count: 1, replaced: 1 };
    return true;
  });

describe("second review", () => {
  it.effect("a filter that could not be restored is never a success", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "open"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      const after = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "done"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      const { page } = sheetPage(
        (call) => (call <= 2 ? before : after),
        (op) =>
          op === "filterCreate" ? new GoogleToolError({ message: "menu missing" }) : undefined,
      );
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result).toMatchObject({
        written: false,
        notRestored: [
          "Restoring the filter: menu missing",
          "Check the filter on A1:B3 and reapply the original hidden values.",
        ],
        filterNotRestored: ["B: open"],
      });
    }),
  );

  it.effect("a hidden column left shown on the target tab is never a success", () =>
    Effect.gen(function* () {
      const cols = '<cols><col min="3" max="3" hidden="1"/></cols>';
      const before = yield* Effect.promise(() =>
        zip({
          "xl/workbook.xml":
            '<workbook xmlns:r="r"><sheets><sheet name="Data" r:id="rId1"/></sheets></workbook>',
          "xl/_rels/workbook.xml.rels":
            '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
          "xl/worksheets/sheet1.xml": `<worksheet>${cols}<sheetData><row r="1">${cellXml("A1", "Key")}${cellXml("B1", "Status")}${cellXml("C1", "Secret")}</row><row r="2">${cellXml("A2", "R1")}${cellXml("B2", "open")}${cellXml("C2", "s")}</row></sheetData></worksheet>`,
        }),
      );
      const after = yield* Effect.promise(() =>
        xlsx([
          ["Key", "Status", "Secret"],
          ["R1", "open", "t"],
        ]),
      );
      const { page } = sheetPage((call) => (call <= 2 ? before : after));
      const result = yield* writeSheet(page, write({ Secret: "t" }));
      expect(result).toMatchObject({
        written: false,
        structure: ["Data: hidden columns changed from [C] to []."],
      });
    }),
  );

  it.effect("each paste call carries checks of the headers and keys it relies on", () =>
    Effect.gen(function* () {
      const before = yield* Effect.promise(() =>
        xlsx([
          ["Key", "Status"],
          ["R1", "open"],
        ]),
      );
      const after = yield* Effect.promise(() =>
        xlsx([
          ["Key", "Status"],
          ["R1", "done"],
          ["R2", "new"],
        ]),
      );
      const { page, log } = sheetPage((call) => (call === 1 ? before : after));
      yield* writeSheet(page, {
        keyColumn: "Key",
        addMissing: true,
        rows: [
          { key: "R1", values: { Status: "done" } },
          { key: "R2", values: { Status: "new" } },
        ],
      });
      const checks = log
        .filter((entry) => entry.op === "sheetWrite")
        .flatMap((entry) => (entry.args as { blocks: Array<{ checks: unknown[] }> }).blocks)
        .map((block) => block.checks);
      expect(checks).toEqual([
        [
          { range: "B1", expect: ["Status"], across: true },
          { range: "A2", expect: ["R1"] },
        ],
        [
          { range: "A1:B1", expect: ["Key", "Status"], across: true },
          { range: "A3", expect: [""] },
        ],
      ]);
    }),
  );

  it.effect("says when the tab shows Google's access-denied page", () =>
    Effect.gen(function* () {
      const { page, ops } = fakePage(() => ({
        url: "https://docs.google.com/spreadsheets/d/abc/edit",
        title: "Access Denied",
        editor: false,
        page: "Sheets You need access Request access You're signed in as ann@example.com",
      }));
      const error = yield* Effect.flip(runMenu(page, { command: "Bold" }));
      expect(error.message).toMatch(/access-denied page for ann@example\.com/);
      expect(ops()).toEqual(["info"]);
      const plain = fakePage(() => ({
        url: "https://docs.google.com/document/d/abc/edit",
        title: "Loading",
        editor: false,
        page: "",
      }));
      expect((yield* Effect.flip(nameVersion(plain.page, "x"))).message).toMatch(
        /not an open Google editor/,
      );
    }),
  );

  it.effect("types nothing when the anchor was found but not selected", () =>
    Effect.gen(function* () {
      const { page, log } = docPage((op) =>
        op === "download"
          ? { bytes: 1, data: text64("Intro\r\nAnchor line\r\nEnd") }
          : op === "docFind"
            ? { count: 1, current: 0 }
            : undefined,
      );
      const error = yield* Effect.flip(
        editDoc(page, { action: "insert", find: "Anchor", html: "<p>New</p>" }),
      );
      expect(error.message).toMatch(/could not be selected/);
      expect(log.filter((entry) => entry.op === "press")).toEqual([]);
    }),
  );

  it.effect("sends no Delete when the last new line was found but not selected", () =>
    Effect.gen(function* () {
      const texts = [
        "Intro\r\nAnchor line\r\nEnd",
        "Intro\r\nAnchor line\r\nNew\r\n* item\r\n\r\nEnd",
      ];
      const { page, log } = docPage((op, args, calls) =>
        op === "download"
          ? { bytes: 1, data: text64(texts[Math.min(calls - 1, 1)]!) }
          : op === "docFind" && args.text === "item"
            ? { count: 1, current: 0 }
            : undefined,
      );
      yield* editDoc(page, {
        action: "insert",
        find: "Anchor",
        html: "<p>New</p><ul><li>item</li></ul>",
      });
      expect(log.filter((entry) => entry.op === "press").map((entry) => entry.args)).toEqual([
        "ArrowRight",
        "Enter",
      ]);
    }),
  );
});

describe("editDoc", () => {
  it.effect(
    "inserts after the anchor with real keys and joins a leftover paragraph at the found end",
    () =>
      Effect.gen(function* () {
        const texts = [
          "Intro\r\nAnchor line\r\nEnd",
          "Intro\r\nAnchor line\r\nNew\r\n* item\r\n\r\nEnd[a]\r\n[a]A comment",
          "Intro\r\nAnchor line\r\nNew\r\n* item\r\nEnd",
        ];
        const { page, log } = docPage((op, _args, calls) =>
          op === "download"
            ? { bytes: 1, data: text64(texts[Math.min(calls - 1, 2)]!) }
            : undefined,
        );
        const result = yield* editDoc(page, {
          action: "insert",
          find: "Anchor",
          html: "<p>New</p><ul><li>item</li></ul>",
        });
        expect(result).toMatchObject({ inserted: true, addedLines: ["New", "* item"] });
        expect(result).not.toHaveProperty("note");
        expect(log.find((entry) => entry.op === "download")!.args).toMatchObject({
          path: "/document/d/doc1/export?format=txt&tab=t.0",
        });
        expect(
          log.filter((entry) => entry.op !== "download").map((entry) => [entry.op, entry.args]),
        ).toEqual([
          ["info", undefined],
          ["docFind", { text: "Anchor line" }],
          ["press", "ArrowRight"],
          ["press", "Enter"],
          ["docPaste", { html: "<p>New</p><ul><li>item</li></ul>", text: "New\nitem" }],
          ["docFind", { text: "item" }],
          ["press", "ArrowRight"],
          ["press", "Delete"],
        ]);
      }),
  );

  it.effect("rejects a doubled insertion and sends no Delete", () =>
    Effect.gen(function* () {
      const texts = [
        "Intro\r\nAnchor line\r\nEnd",
        "Intro\r\nAnchor line\r\nNew\r\nNew\r\n\r\nEnd",
      ];
      const { page, log } = docPage((op, _args, calls) =>
        op === "download" ? { bytes: 1, data: text64(texts[Math.min(calls - 1, 1)]!) } : undefined,
      );
      const result = yield* editDoc(page, { action: "insert", find: "Anchor", html: "<p>New</p>" });
      expect(result).toMatchObject({ inserted: false });
      expect(log.filter((entry) => entry.op === "press").map((entry) => entry.args)).toEqual([
        "ArrowRight",
        "Enter",
      ]);
    }),
  );

  it.effect("a replace that left the document unchanged is not verified", () =>
    Effect.gen(function* () {
      const { page } = docPage((op) =>
        op === "download" ? { bytes: 1, data: text64("A B") } : undefined,
      );
      const result = yield* editDoc(page, { action: "replace", find: "A", text: "B" });
      expect(result).toMatchObject({ replaced: 1, verified: false });
    }),
  );

  it.effect("does not comment when the requested match can't be selected", () =>
    Effect.gen(function* () {
      const bytes = yield* Effect.promise(() => docx("<w:p><w:r><w:t>Hello</w:t></w:r></w:p>", []));
      const { page, ops } = docPage((op) =>
        op === "download" ? { bytes: 1, data: bytes } : undefined,
      );
      const result = yield* Effect.flip(
        editDoc(page, { action: "comment", find: "Hello", occurrence: 2, text: "Note" }),
      );
      expect(result.message).toMatch(/match 2 could not be selected/);
      expect(ops()).not.toContain("docComment");
    }),
  );

  it.effect("a reply that lands on another thread is not reported as posted", () =>
    Effect.gen(function* () {
      const body = "<w:p><w:r><w:t>Hello</w:t></w:r></w:p>";
      const roots = [
        { id: 0, text: "Check A", date: "D0", para: "P0" },
        { id: 1, text: "Check B", date: "D1", para: "P1" },
      ];
      const before = yield* Effect.promise(() => docx(body, roots));
      const wrong = yield* Effect.promise(() =>
        docx(body, [...roots, { id: 2, text: "Done", date: "D2", para: "P2", parent: "P1" }]),
      );
      const { page } = docPage((op, _args, calls) =>
        op === "download" ? { bytes: 1, data: calls === 1 ? before : wrong } : undefined,
      );
      expect(
        yield* editDoc(page, { action: "reply", find: "Check A", text: "Done" }),
      ).toMatchObject({
        replied: false,
      });
    }),
  );

  it.effect("keeps the account index in export paths", () =>
    Effect.gen(function* () {
      const bytes = yield* Effect.promise(() => docx("<w:p><w:r><w:t>Hi</w:t></w:r></w:p>", []));
      const { page, log } = docPage((op, args) =>
        op === "info"
          ? { ...docInfo, url: "https://docs.google.com/document/u/1/d/doc1/edit" }
          : op === "download"
            ? { bytes: 1, data: String(args.path).includes("docx") ? bytes : text64("Hi") }
            : undefined,
      );
      yield* readDoc(page);
      expect(log.filter((entry) => entry.op === "download").map((entry) => entry.args)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "/document/u/1/d/doc1/export?format=md" }),
        ]),
      );
    }),
  );
});

describe("menu and checkpoint", () => {
  it.effect("returns close names instead of guessing a command", () =>
    Effect.gen(function* () {
      const { page } = fakePage((op) =>
        op === "info" ? sheetInfo : { ran: false, options: ["Insert chart"] },
      );
      expect(yield* runMenu(page, { command: "chart" })).toMatchObject({
        ran: false,
        options: ["Insert chart"],
      });
    }),
  );

  it.effect("leaves an already named version alone", () =>
    Effect.gen(function* () {
      const { page } = fakePage((op) =>
        op === "info" ? sheetInfo : { existing: "Before import" },
      );
      expect(yield* nameVersion(page, "Before Scient agent")).toMatchObject({
        named: false,
        existing: "Before import",
      });
    }),
  );
});

describe("interrupted Google edits", () => {
  it.effect.each([
    { timeout: true, name: "does not race a pending script with cleanup" },
    { timeout: false, name: "keeps the original filter values when the person takes over" },
  ])("$name", ({ timeout }) =>
    Effect.gen(function* () {
      const workbook = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "open"],
            ["R2", "x"],
          ],
          filter,
          [2],
        ),
      );
      let stopped = false;
      const { page, ops } = sheetPage(
        () => workbook,
        (op) => {
          if (op === "sheetWrite") stopped = true;
          if (stopped)
            return new GoogleToolError({
              message: timeout
                ? 'The script keeps running in the page. Wait for its result with preview_evaluate({jobId: "abcd1234", timeoutMs}) on the same tab.'
                : "The person used this tab. Call preview_snapshot now.",
            });
          return undefined;
        },
      );
      const result = yield* writeSheet(page, write({ Status: "done" }));
      expect(result.written).toBe(false);
      if (timeout) {
        expect(ops().at(-1)).toBe("sheetWrite");
        expect(result).toMatchObject({
          error: expect.stringMatching(/outcome is unknown.*do not retry/i),
        });
      }
      expect(result).toMatchObject({ filterNotRestored: ["B: open"] });
    }),
  );

  it.effect("rejects a comment when Docs counts suggested text as another match", () =>
    Effect.gen(function* () {
      const bytes = yield* Effect.promise(() =>
        docx("<w:p><w:r><w:t>foo foo</w:t></w:r></w:p>", []),
      );
      const { page, ops } = docPage((op) =>
        op === "download"
          ? { bytes: 1, data: bytes }
          : op === "docFind"
            ? { current: 2, count: 3 }
            : undefined,
      );
      const error = yield* Effect.flip(
        editDoc(page, { action: "comment", find: "foo", occurrence: 2, text: "QA" }),
      );
      expect(error.message).toMatch(/3.*2/);
      expect(ops()).not.toContain("docComment");
    }),
  );
});

it.effect(
  "checks the exact insertion before repeated blanks in a commented export without deleting any",
  () =>
    Effect.gen(function* () {
      const lines = ["Trial blue baseline.[a][b]", "Final sentinel.", "Last QA check."];
      const notes = ["[a]QA test only", "[b]QA reply only"];
      const exports = [
        [...lines, "", "", "", "", ...notes],
        [...lines, "End of test.", "", "", "", "", "", "", ...notes],
      ];
      const { page, log } = docPage((op, _args, calls) =>
        op === "download"
          ? { bytes: 1, data: text64(exports[Math.min(calls - 1, 1)]!.join("\r\n")) }
          : undefined,
      );
      const result = yield* editDoc(page, {
        action: "insert",
        find: "Last QA check.",
        html: "<p><b>End</b> of test.</p>",
      });
      expect(result).toMatchObject({
        inserted: true,
        addedLines: ["End of test."],
        note: expect.stringMatching(/blank lines/i),
      });
      expect(log.filter((entry) => entry.op === "press").map((entry) => entry.args)).toEqual([
        "ArrowRight",
        "Enter",
      ]);
    }),
);
