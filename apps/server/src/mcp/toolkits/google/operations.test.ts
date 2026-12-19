import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Yazl from "yazl";

import { GoogleToolError } from "./GoogleToolError.ts";
import { editDoc, nameVersion, runMenu, writeSheet, type GooglePage } from "./operations.ts";
import type { PageOperation } from "./pageScripts.ts";

const zip = async (files: Record<string, string>) => {
  const file = new Yazl.ZipFile();
  for (const [name, text] of Object.entries(files)) file.addBuffer(Buffer.from(text), name);
  file.end();
  const chunks: Buffer[] = [];
  for await (const chunk of file.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("base64");
};

const cellXml = (ref: string, value: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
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

/** A page that answers each operation from a script and records what it was asked. */
const fakePage = (
  answer: (op: PageOperation, args: Record<string, unknown>, calls: number) => unknown,
) => {
  const log: Array<{ op: PageOperation | "press"; args: unknown }> = [];
  const page: GooglePage = {
    call: <A>(op: PageOperation, args?: unknown) => {
      log.push({ op, args });
      const value = answer(
        op,
        (args ?? {}) as Record<string, unknown>,
        log.filter((entry) => entry.op === op).length,
      );
      return isToolError(value) ? Effect.fail(value) : Effect.succeed(value as A);
    },
    press: (key) => Effect.sync(() => void log.push({ op: "press", args: key })),
    save: (name) => Effect.succeed(`/tmp/${name}`),
    readBackPauseMs: 0,
  };
  return { page, log };
};

const sheetInfo = {
  url: "https://docs.google.com/spreadsheets/d/abc/edit#gid=0",
  title: "Plan - Google Sheets",
  sheet: { active: "Data", selection: "A1" },
};

describe("writeSheet", () => {
  it.effect("dry run plans from a live read and touches nothing", () =>
    Effect.gen(function* () {
      const workbook = yield* Effect.promise(() =>
        xlsx([
          ["Key", "Status"],
          ["R1", "open"],
        ]),
      );
      const { page, log } = fakePage((op) =>
        op === "info" ? sheetInfo : { bytes: 1, data: workbook },
      );
      const result = yield* writeSheet(page, {
        keyColumn: "Key",
        rows: [{ key: "R1", values: { Status: "done" } }],
        dryRun: true,
      });
      expect(result).toMatchObject({
        written: false,
        changes: [{ cell: "B2", before: "open", after: "done" }],
      });
      expect(log.map((entry) => entry.op)).toEqual(["info", "download"]);
      expect(log[1]!.args).toMatchObject({ path: "/spreadsheets/d/abc/export?format=xlsx" });
    }),
  );

  it.effect(
    "stages values, turns a filter that hides a target off and back on, then verifies",
    () =>
      Effect.gen(function* () {
        const filter = '<autoFilter ref="A1:B3"/>';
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
        const { page, log } = fakePage((op, _args, calls) =>
          op === "info"
            ? sheetInfo
            : op === "download"
              ? { bytes: 1, data: calls === 1 ? before : after }
              : op === "filterRead"
                ? [{ column: "B", condition: "", hidden: ["open"] }]
                : op === "filterCreate"
                  ? { unrestored: [] }
                  : true,
        );
        const result = yield* writeSheet(page, {
          keyColumn: "Key",
          rows: [{ key: "R1", values: { Status: "done" } }],
        });
        expect(result).toMatchObject({ written: true });
        expect(result).not.toHaveProperty("mismatches");
        expect(log.map((entry) => entry.op).filter((op) => op !== "download")).toEqual([
          "info",
          "filterRead",
          "filterRemove",
          "sheetWrite",
          "filterCreate",
          "sheetRestoreView",
        ]);
        expect(log.find((entry) => entry.op === "sheetWrite")!.args).toMatchObject({
          sheet: "Data",
          blocks: [{ target: "B2", scratch: "D1" }],
          clear: "D1",
        });
        expect(log.find((entry) => entry.op === "filterCreate")!.args).toMatchObject({
          range: "A1:B3",
          columns: [{ column: "B", hidden: ["open"] }],
        });
      }),
  );

  it.effect("clears the scratch area and restores the filter when a step fails", () =>
    Effect.gen(function* () {
      const filter = '<autoFilter ref="A1:B3"/>';
      const workbook = yield* Effect.promise(() =>
        xlsx(
          [
            ["Key", "Status"],
            ["R1", "open"],
          ],
          filter,
          [2],
        ),
      );
      const { page, log } = fakePage((op, args) =>
        op === "info"
          ? sheetInfo
          : op === "download"
            ? { bytes: 1, data: workbook }
            : op === "filterRead"
              ? []
              : op === "filterCreate"
                ? { unrestored: [] }
                : op === "sheetWrite" && (args.blocks as unknown[]).length > 0
                  ? new GoogleToolError({ message: "Selecting B2 selected B3 instead" })
                  : true,
      );
      const result = yield* writeSheet(page, {
        keyColumn: "Key",
        rows: [{ key: "R1", values: { Status: "done" } }],
      });
      expect(result).toMatchObject({ written: false, error: "Selecting B2 selected B3 instead" });
      const after = log.slice(log.findIndex((entry) => entry.op === "sheetWrite"));
      expect(after.map((entry) => entry.op).filter((op) => op !== "download")).toEqual([
        "sheetWrite",
        "sheetWrite",
        "filterCreate",
        "sheetRestoreView",
      ]);
      expect(after[1]!.args).toMatchObject({ blocks: [], clear: "D1" });
    }),
  );
});

describe("editDoc", () => {
  const docInfo = {
    url: "https://docs.google.com/document/d/doc1/edit?tab=t.0",
    title: "Notes - Google Docs",
  };

  it.effect(
    "inserts after the anchor paragraph with real keys and joins a leftover empty paragraph",
    () =>
      Effect.gen(function* () {
        const texts = [
          "Intro\r\nAnchor line\r\nEnd",
          "Intro\r\nAnchor line\r\nNew\r\n* item\r\n\r\nEnd",
          "Intro\r\nAnchor line\r\nNew\r\n* item\r\nEnd",
        ];
        const { page, log } = fakePage((op, _args, calls) =>
          op === "info"
            ? docInfo
            : op === "download"
              ? { bytes: 1, data: Buffer.from(texts[Math.min(calls - 1, 2)]!).toString("base64") }
              : op === "docFind"
                ? { count: 1, current: 1 }
                : true,
        );
        const result = yield* editDoc(page, {
          action: "insert",
          find: "Anchor",
          html: "<p>New</p><ul><li>item</li></ul>",
        });
        expect(result).toMatchObject({ inserted: true, addedLines: ["New", "* item"] });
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
          ["press", "Delete"],
        ]);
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
