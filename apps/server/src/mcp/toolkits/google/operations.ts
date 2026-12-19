import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";

import { columnName, rangeRef, shiftFormula, type RangeAddress } from "./a1.ts";
import {
  anchorTail,
  checkInsertion,
  htmlTextLines,
  markdownLines,
  readDocDiscussion,
  textExportLines,
} from "./docDiscussion.ts";
import { PAGE_ARGUMENT_BUDGET, type PageOperation } from "./pageScripts.ts";
import {
  compareReads,
  describeSheet,
  groupBlocks,
  planWrite,
  scratchAreas,
  sheetClipboard,
  SheetPlanError,
  type Block,
  type ReadComparison,
  type WriteRequest,
  type WriteValue,
} from "./sheetPlan.ts";
import { GoogleToolError } from "./GoogleToolError.ts";
import { cellAt, readXlsx } from "./xlsx.ts";

/** One Google editor tab, driven through page operations and real key presses. */
export interface GooglePage {
  readonly call: <A>(
    op: PageOperation,
    args?: unknown,
    timeoutMs?: number,
  ) => Effect.Effect<A, GoogleToolError>;
  readonly press: (key: string) => Effect.Effect<void, GoogleToolError>;
  /** Saves a large result where the agent can read it; returns the path. */
  readonly save: (name: string, contents: string) => Effect.Effect<string, GoogleToolError>;
  /** How long to wait before each read-back: exports trail edits, and Google throttles repeats. */
  readonly readBackPauseMs?: number;
}

/** Results above this many characters go to a file instead of the reply. */
export const INLINE_LIMIT = 40_000;
const CHUNK = 60_000;
const READ_BACK_TRIES = 4;
const READ_BACK_PAUSE_MS = 2_500;

interface PageInfo {
  readonly url: string;
  readonly title: string;
  readonly sheet?: { readonly active: string; readonly selection: string };
  readonly docMode?: string;
}

export interface GoogleFile extends PageInfo {
  readonly kind: "spreadsheets" | "document" | "presentation";
  readonly id: string;
  /** Path up to the file id, keeping any `/u/N` account index. */
  readonly base: string;
  /** A Docs tab (`t.…`) to export instead of the first one. */
  readonly docTab?: string;
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const failure = (message: string) => new GoogleToolError({ message });
const attempt = <A>(work: () => Promise<A>, what: string) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) => failure(`${what}: ${cause instanceof Error ? cause.message : String(cause)}`),
  });

export const openFile = Effect.fn("GoogleTools.openFile")(function* (page: GooglePage) {
  const info = yield* page.call<PageInfo>("info");
  const url = new URL(info.url);
  const match = /^(.*\/(spreadsheets|document|presentation)\/d\/([A-Za-z0-9_-]+))/.exec(
    url.pathname,
  );
  if (url.hostname !== "docs.google.com" || !match)
    return yield* failure(
      `The tab shows ${info.url}, not a Google Docs, Sheets or Slides file. Open the file with preview_open first.`,
    );
  const docTab = url.searchParams.get("tab");
  return {
    ...info,
    kind: match[2] as GoogleFile["kind"],
    id: match[3]!,
    base: match[1]!,
    ...(docTab ? { docTab } : {}),
  } satisfies GoogleFile;
});

const download = Effect.fn("GoogleTools.download")(function* (page: GooglePage, path: string) {
  const start = page.call<{ bytes: number; data?: string; id?: string; chunks?: number }>(
    "download",
    { path, chunk: CHUNK },
    60_000,
  );
  // Google answers 429 to exports requested in quick succession; waiting a few seconds clears it.
  const first = yield* start.pipe(
    Effect.retry({
      while: (error) => error.message.includes(" 429 "),
      schedule: Schedule.exponential("2 seconds"),
      times: 4,
    }),
  );
  let encoded = first.data ?? "";
  for (let index = 0; first.id !== undefined && index < (first.chunks ?? 0); index++)
    encoded += yield* page.call<string>("downloadChunk", { id: first.id, index, chunk: CHUNK });
  return new Uint8Array(Buffer.from(encoded, "base64"));
});

const readWorkbook = (page: GooglePage, file: GoogleFile) =>
  download(page, `${file.base}/export?format=xlsx`).pipe(
    Effect.flatMap((bytes) => attempt(() => readXlsx(bytes), "Reading the sheet export failed")),
  );

const requireKind = (file: GoogleFile, kind: GoogleFile["kind"], tool: string) =>
  file.kind === kind
    ? Effect.void
    : Effect.fail(
        failure(
          `${tool} works on a Google ${kind === "spreadsheets" ? "Sheet" : "Doc"}; this tab shows a ${file.kind}.`,
        ),
      );

export const readSheet = Effect.fn("GoogleTools.readSheet")(function* (
  page: GooglePage,
  input: { readonly sheets?: ReadonlyArray<string> | undefined },
) {
  const file = yield* openFile(page);
  yield* requireKind(file, "spreadsheets", "google_sheet_read");
  const workbook = yield* readWorkbook(page, file);
  const names = workbook.sheets.map((sheet) => sheet.name);
  const unknown = (input.sheets ?? []).filter((name) => !names.includes(name));
  if (unknown.length > 0)
    return yield* failure(`No tab named ${unknown.join(", ")}. Tabs: ${names.join(", ")}.`);
  const chosen = workbook.sheets.filter(
    (sheet) => !input.sheets || input.sheets.includes(sheet.name),
  );
  const tabs = chosen.map((sheet) => describeSheet(sheet, true));
  const head = {
    title: file.title.replace(/ - Google Sheets$/, ""),
    url: file.url,
    readAt: DateTime.formatIso(yield* DateTime.now),
  };
  const json = yield* encodeJson({
    ...head,
    tabs,
  }).pipe(Effect.mapError((error) => failure(`The sheet could not be encoded: ${error.message}`)));
  if (json.length <= INLINE_LIMIT) return { ...head, tabs };
  const path = yield* page.save(`sheet-${file.id}.json`, json);
  return {
    ...head,
    tabs: chosen.map((sheet) => describeSheet(sheet, false)),
    path,
    note: "The values and formulas are in the JSON file at path, in the same shape as tabs.",
  };
});

/** Splits page work into calls that fit one evaluate expression. */
function batches<T>(items: ReadonlyArray<T>, size: (item: T) => number, maxItems = 30): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const item of items) {
    const cost = size(item);
    if (
      current.length > 0 &&
      (used + cost > PAGE_ARGUMENT_BUDGET - 2_000 || current.length >= maxItems)
    ) {
      out.push(current);
      current = [];
      used = 0;
    }
    if (cost > PAGE_ARGUMENT_BUDGET - 2_000)
      throw new SheetPlanError({
        message: "One block of cells is too large for one paste; write fewer rows per call.",
      });
    current.push(item);
    used += cost;
  }
  if (current.length > 0) out.push(current);
  return out;
}

const isFormula = (value: WriteValue) => typeof value === "object" && value !== null;

export const writeSheet = Effect.fn("GoogleTools.writeSheet")(function* (
  page: GooglePage,
  input: WriteRequest & {
    readonly sheet?: string | undefined;
    readonly dryRun?: boolean | undefined;
  },
) {
  const started = yield* Clock.currentTimeMillis;
  const file = yield* openFile(page);
  yield* requireKind(file, "spreadsheets", "google_sheet_write");
  const sheetName = input.sheet ?? file.sheet?.active;
  if (!sheetName) return yield* failure("Could not tell which sheet tab is open; pass sheet.");
  const before = yield* readWorkbook(page, file);
  const sheet = before.sheets.find((candidate) => candidate.name === sheetName);
  if (!sheet)
    return yield* failure(
      `No tab named ${sheetName}. Tabs: ${before.sheets.map((candidate) => candidate.name).join(", ")}.`,
    );
  const plan = yield* Effect.try({
    try: () => planWrite(sheet, input),
    catch: (cause) => failure(cause instanceof Error ? cause.message : String(cause)),
  });

  const filter = sheet.filter;
  const hiddenTargets = filter
    ? [...new Set(plan.changes.map((change) => change.row))].filter(
        (row) => sheet.hiddenRows.has(row) && row > filter.top && row <= filter.bottom,
      )
    : [];
  const newBottom = plan.added.at(-1)?.row;
  const filterAfter: RangeAddress | undefined =
    filter &&
    newBottom !== undefined &&
    filter.bottom >= plan.headerRow &&
    newBottom > filter.bottom
      ? { ...filter, bottom: newBottom }
      : filter;
  const resetFilter = filter !== undefined && (hiddenTargets.length > 0 || filterAfter !== filter);
  const summary = {
    sheet: sheetName,
    headerRow: plan.headerRow,
    changes: plan.changes.map(({ cell, key, column, before: was, after }) => ({
      cell,
      key,
      column,
      before: was,
      after,
    })),
    ...(plan.added.length > 0
      ? {
          added: plan.added.map((row) => ({
            row: row.row,
            key: row.key,
            ...(plan.templateRow ? { formattedLike: plan.templateRow } : {}),
          })),
        }
      : {}),
    unchanged: plan.unchanged,
    ...(resetFilter
      ? {
          filter: `The filter on ${rangeRef(filter!)} ${hiddenTargets.length > 0 ? `hides target rows ${hiddenTargets.join(", ")}` : "does not cover the new rows"}; the write turns it off and back on${filterAfter !== filter ? ` over ${rangeRef(filterAfter!)}` : ""} with the same hidden values.`,
        }
      : {}),
  };
  if (input.dryRun || (plan.changes.length === 0 && plan.added.length === 0))
    return { ...summary, written: false };

  const quoted = (block: Block) => {
    const clip = sheetClipboard(block);
    return { target: rangeRef(block), html: clip.html, text: clip.text };
  };
  // Exact values go through a scratch area and "Paste values only", which keeps each cell's
  // formatting; formulas are pasted in place. New rows are pasted whole, then formatted
  // like the template row.
  const valueBlocks = groupBlocks(
    plan.changes
      .filter((change) => !isFormula(change.after))
      .map((change) => ({ ...change, value: change.after })),
  );
  const formulaBlocks = groupBlocks(
    plan.changes
      .filter((change) => isFormula(change.after))
      .map((change) => ({ ...change, value: change.after })),
  );
  const { areas, bounds } = scratchAreas(sheet, valueBlocks);
  const expected = new Map<string, WriteValue>();
  for (const change of plan.changes) expected.set(change.cell, change.after);
  const newCells: Array<{ row: number; col: number; value: WriteValue }> = [];
  for (const row of plan.added) {
    const given = new Map(row.cells.map((cell) => [cell.col, cell.after]));
    for (let col = plan.tableColumns.left; col <= plan.tableColumns.right; col++) {
      const template = plan.templateRow ? cellAt(sheet, plan.templateRow, col) : undefined;
      const value: WriteValue =
        given.get(col) ??
        (template?.formula !== undefined
          ? { formula: shiftFormula(template.formula, row.row - plan.templateRow!, 0) }
          : null);
      newCells.push({ row: row.row, col, value });
      expected.set(`${columnName(col)}${row.row}`, value);
    }
  }
  const newBlocks = groupBlocks(newCells);
  const pageBlocks = [
    ...valueBlocks.map((block, index) => ({ ...quoted(block), scratch: rangeRef(areas[index]!) })),
    ...formulaBlocks.map(quoted),
    ...newBlocks.map(quoted),
  ];

  const timing: Record<string, number> = {};
  const timed = Effect.fn("GoogleTools.timed")(function* <A, E>(
    name: string,
    work: Effect.Effect<A, E>,
  ) {
    const at = yield* Clock.currentTimeMillis;
    const value = yield* work;
    timing[name] = (timing[name] ?? 0) + (yield* Clock.currentTimeMillis) - at;
    return value;
  });

  type FilterColumn = { column: string; condition: string; hidden: ReadonlyArray<string> };
  let criteria: ReadonlyArray<FilterColumn> = [];
  let filterRemoved = false;
  let unrestored: ReadonlyArray<string> = [];
  const restoreFilter = Effect.gen(function* () {
    if (!filterRemoved) return;
    const restored = yield* page.call<{ unrestored: string[] }>(
      "filterCreate",
      {
        sheet: sheetName,
        range: rangeRef(filterAfter!),
        row: filter!.top,
        columns: criteria.filter((column) => column.hidden.length > 0),
      },
      60_000,
    );
    filterRemoved = false;
    unrestored = [
      ...restored.unrestored,
      ...criteria
        .filter((column) => column.condition !== "")
        .map((column) => `${column.column}: condition "${column.condition}"`),
    ];
  });
  // Columns a person hid stay reachable only while shown: show those the write touches, then
  // hide them again.
  const touched = new Set<number>();
  for (const block of [...valueBlocks, ...formulaBlocks, ...newBlocks])
    for (let col = block.left; col <= block.right; col++) touched.add(col);
  if (resetFilter) for (let col = filter!.left; col <= filter!.right; col++) touched.add(col);
  const hiddenTouched = [...touched]
    .filter((col) => sheet.hiddenColumns.has(col))
    .toSorted((a, b) => a - b);
  let shownColumns: number[] = [];
  let scratchUsed = false;
  const rehide = Effect.gen(function* () {
    if (shownColumns.length === 0) return;
    yield* page.call("columnsHide", { sheet: sheetName, columns: shownColumns.map(columnName) });
    shownColumns = [];
  });
  const write = Effect.gen(function* () {
    if (hiddenTouched.length > 0) {
      yield* timed(
        "showColumns",
        page.call("columnsShow", {
          sheet: sheetName,
          spans: hiddenTouched.map(
            (col) => `${columnName(Math.max(0, col - 1))}1:${columnName(col + 1)}1`,
          ),
        }),
      );
      shownColumns = hiddenTouched;
    }
    if (resetFilter) {
      const columns = Array.from({ length: filter!.right - filter!.left + 1 }, (_, index) =>
        columnName(filter!.left + index),
      );
      criteria = yield* timed(
        "filterRead",
        page.call<FilterColumn[]>(
          "filterRead",
          { sheet: sheetName, row: filter!.top, columns },
          60_000,
        ),
      );
      yield* timed(
        "filterRemove",
        page.call("filterRemove", {
          sheet: sheetName,
          cell: `${columnName(filter!.left)}${filter!.top}`,
        }),
      );
      filterRemoved = true;
    }
    const groups = batches(pageBlocks, (block) => block.html.length + block.text.length + 200);
    for (const [index, group] of groups.entries()) {
      scratchUsed ||= group.some((block) => "scratch" in block);
      yield* timed(
        "paste",
        page.call(
          "sheetWrite",
          {
            sheet: sheetName,
            blocks: group,
            ...(index === groups.length - 1 && bounds ? { clear: rangeRef(bounds) } : {}),
          },
          60_000,
        ),
      );
    }
    scratchUsed = false;
    if (plan.templateRow && plan.added.length > 0)
      yield* timed(
        "formatNewRows",
        page.call("sheetCopyFormat", {
          sheet: sheetName,
          source: rangeRef({
            top: plan.templateRow,
            bottom: plan.templateRow,
            ...plan.tableColumns,
          }),
          target: rangeRef({
            top: plan.added[0]!.row,
            bottom: plan.added.at(-1)!.row,
            ...plan.tableColumns,
          }),
        }),
      );
    yield* timed("filterCreate", restoreFilter);
    yield* timed("hideColumns", rehide);
  });
  // A failed step still clears the scratch area and puts the filter and hidden columns back.
  const failedWith = yield* write.pipe(
    Effect.as(undefined),
    Effect.catch((error: GoogleToolError) =>
      Effect.gen(function* () {
        if (scratchUsed && bounds)
          yield* page
            .call("sheetWrite", { sheet: sheetName, blocks: [], clear: rangeRef(bounds) })
            .pipe(Effect.ignore);
        yield* restoreFilter.pipe(Effect.ignore);
        yield* rehide.pipe(Effect.ignore);
        return error.message;
      }),
    ),
  );
  if (file.sheet)
    yield* page
      .call("sheetRestoreView", { sheet: file.sheet.active, selection: file.sheet.selection })
      .pipe(Effect.ignore);

  // Sheets saves a moment after the edit; read back until the target matches or tries run out.
  let comparison: ReadComparison | undefined;
  const readStarted = yield* Clock.currentTimeMillis;
  for (let tries = 0; tries < READ_BACK_TRIES; tries++) {
    yield* Effect.sleep(page.readBackPauseMs ?? READ_BACK_PAUSE_MS);
    comparison = compareReads(before, yield* readWorkbook(page, file), {
      sheet: sheetName,
      cells: expected,
      filter: filterAfter ?? null,
    });
    // After a failure one read shows where things stand; waiting won't fix the target.
    if (comparison.mismatches.length === 0 || failedWith !== undefined) break;
  }
  timing.readBack = (yield* Clock.currentTimeMillis) - readStarted;
  const { mismatches, outside, structure } = comparison!;
  return {
    ...summary,
    written: failedWith === undefined && mismatches.length === 0,
    ...(failedWith ? { error: failedWith } : {}),
    ...(mismatches.length > 0
      ? { mismatches: mismatches.slice(0, 50), mismatchCount: mismatches.length }
      : {}),
    ...(outside.length > 0
      ? {
          outsideChanges: outside.slice(0, 30),
          outsideChangeCount: outside.length,
          outsideNote:
            "Cells outside the target differ from before the write: someone else may be editing, or a formula depends on the written cells.",
        }
      : {}),
    ...(structure.length > 0 ? { structure } : {}),
    ...(unrestored.length > 0
      ? {
          filterNotRestored: unrestored,
          filterNote: "Put these filter settings back by hand or tell the person.",
        }
      : {}),
    ms: (yield* Clock.currentTimeMillis) - started,
    timing,
  };
});

const exportPath = (file: GoogleFile, format: string) =>
  `${file.base}/export?format=${format}${file.docTab ? `&tab=${encodeURIComponent(file.docTab)}` : ""}`;

const readMarkdown = (page: GooglePage, file: GoogleFile) =>
  download(page, exportPath(file, "md")).pipe(
    Effect.map((bytes) => new TextDecoder().decode(bytes)),
  );

const readText = (page: GooglePage, file: GoogleFile) =>
  download(page, exportPath(file, "txt")).pipe(
    Effect.map((bytes) => new TextDecoder().decode(bytes)),
  );

const readDiscussion = (page: GooglePage, file: GoogleFile) =>
  download(page, exportPath(file, "docx")).pipe(
    Effect.flatMap((bytes) => attempt(() => readDocDiscussion(bytes), "Reading comments failed")),
  );

export const readDoc = Effect.fn("GoogleTools.readDoc")(function* (page: GooglePage) {
  const file = yield* openFile(page);
  yield* requireKind(file, "document", "google_doc_read");
  const [markdown, discussion] = yield* Effect.all([
    readMarkdown(page, file),
    readDiscussion(page, file),
  ]);
  const head = {
    title: file.title.replace(/ - Google Docs$/, ""),
    url: file.url,
    readAt: DateTime.formatIso(yield* DateTime.now),
  };
  const body =
    markdown.length <= INLINE_LIMIT
      ? { markdown }
      : {
          markdownPath: yield* page.save(`doc-${file.id}.md`, markdown),
          markdownStart: markdown.slice(0, 2_000),
        };
  return {
    ...head,
    ...body,
    comments: discussion.comments,
    suggestions: discussion.suggestions,
    ...(discussion.suggestions.length > 0
      ? {
          note: "The Markdown shows suggested insertions and deletions together; suggestions lists them separately.",
        }
      : {}),
  };
});

/** Reads until `ready` holds for a fresh read, since exports trail edits by a moment. */
const readUntil = Effect.fn("GoogleTools.readUntil")(function* <A>(
  page: GooglePage,
  read: Effect.Effect<A, GoogleToolError>,
  ready: (value: A) => boolean,
) {
  let value: A | undefined;
  for (let tries = 0; tries < READ_BACK_TRIES && (value === undefined || !ready(value)); tries++) {
    yield* Effect.sleep(page.readBackPauseMs ?? READ_BACK_PAUSE_MS);
    value = yield* read;
  }
  return value!;
});

export interface DocEditInput {
  readonly action: "insert" | "replace" | "comment" | "reply";
  readonly find: string;
  readonly occurrence?: number | undefined;
  readonly html?: string | undefined;
  readonly text?: string | undefined;
  readonly suggest?: boolean | undefined;
  readonly all?: boolean | undefined;
}

export const editDoc = Effect.fn("GoogleTools.editDoc")(function* (
  page: GooglePage,
  input: DocEditInput,
) {
  const started = yield* Clock.currentTimeMillis;
  const file = yield* openFile(page);
  yield* requireKind(file, "document", "google_doc_edit");
  const needs = (field: "html" | "text") =>
    input[field] === undefined || input[field] === ""
      ? Effect.fail(failure(`${input.action} needs ${field}.`))
      : Effect.succeed(input[field]!);
  // Suggesting mode is the person's setting too: switch only for this edit, then back.
  const inMode = <A>(work: Effect.Effect<A, GoogleToolError>) =>
    input.suggest && (input.action === "insert" || input.action === "replace")
      ? Effect.acquireUseRelease(
          page.call<string>("docMode", { mode: "Suggesting" }),
          () => work,
          (previous) =>
            page
              .call("docMode", {
                mode: previous.replace(/\s+/g, "") === "" ? "Editing" : previous.trim(),
              })
              .pipe(Effect.ignore),
        )
      : work;

  if (input.action === "insert") {
    const html = yield* needs("html");
    // Exports are throttled after a few in a row, so each check reads as little as it can.
    // The plain-text export shows empty paragraphs but leaves suggestions out; the Markdown
    // export includes suggested text, so suggestions are checked there.
    const readLines = input.suggest
      ? readMarkdown(page, file).pipe(Effect.map(markdownLines))
      : readText(page, file).pipe(Effect.map(textExportLines));
    const before = yield* readLines;
    const anchor = anchorTail(before, input.find, input.occurrence);
    if (!anchor) return yield* failure(`No paragraph contains "${input.find}".`);
    if (anchor.ambiguous)
      return yield* failure(
        `The paragraph containing "${input.find}" appears more than once; pass occurrence or a longer find.`,
      );
    const inserted = htmlTextLines(html);
    yield* inMode(
      Effect.gen(function* () {
        const found = yield* page.call<{ count: number }>("docFind", { text: anchor.tail });
        if (found.count !== 1)
          return yield* failure(
            `The end of the anchor paragraph matched ${found.count} times in the editor.`,
          );
        // Real keys: the editor ignores script-made navigation keys.
        yield* page.press("ArrowRight");
        yield* page.press("Enter");
        yield* page.call("docPaste", { html, text: inserted.join("\n") });
      }),
    );
    const landed = (lines: ReadonlyArray<string>) =>
      inserted.every((line) => lines.some((candidate) => candidate.includes(line)));
    let after = yield* readUntil(page, readLines, landed);
    let check = checkInsertion(before, after, anchor.tail, inserted);
    // Content ending in a list or table leaves the paragraph Enter made; the cursor sits just
    // before it, so a forward delete joins it back.
    if (check.trailingBlank && !input.suggest) {
      yield* page.press("Delete");
      const length = after.length;
      after = yield* readUntil(page, readLines, (lines) => lines.length < length);
      check = checkInsertion(before, after, anchor.tail, inserted);
    }
    return {
      inserted: check.problems.length === 0,
      after: anchor.paragraph,
      addedLines: check.added.slice(0, 40),
      ...(check.problems.length > 0 ? { problems: check.problems } : {}),
      ...(input.suggest ? { suggested: true } : {}),
      ms: (yield* Clock.currentTimeMillis) - started,
    };
  }

  if (input.action === "replace") {
    const text = input.text ?? "";
    const result = yield* inMode(
      page.call<{ count: number; replaced: number }>("docReplace", {
        text: input.find,
        replacement: text,
        occurrence: input.occurrence,
        all: input.all,
      }),
    );
    if (result.replaced === 0)
      return yield* failure(
        result.count === 0
          ? `"${input.find}" is not in the document.`
          : `Match ${input.occurrence ?? 1} of ${result.count} was not found.`,
      );
    if (input.suggest) {
      const discussion = yield* readUntil(page, readDiscussion(page, file), (read) =>
        read.suggestions.some(
          (suggestion) => suggestion.text === text || suggestion.replaces === input.find,
        ),
      );
      const found = discussion.suggestions.filter(
        (suggestion) => suggestion.text === text || suggestion.replaces === input.find,
      );
      return {
        replaced: result.replaced,
        matches: result.count,
        suggested: found.length > 0,
        suggestions: found,
        ms: (yield* Clock.currentTimeMillis) - started,
      };
    }
    const markdown = yield* readUntil(
      page,
      readMarkdown(page, file),
      (read) => text === "" || read.includes(text),
    );
    return {
      replaced: result.replaced,
      matches: result.count,
      verified: text === "" || markdown.includes(text),
      ms: (yield* Clock.currentTimeMillis) - started,
    };
  }

  if (input.action === "comment") {
    const text = yield* needs("text");
    const found = yield* page.call<{ count: number }>("docFind", {
      text: input.find,
      occurrence: input.occurrence,
    });
    if (found.count === 0) return yield* failure(`"${input.find}" is not in the document.`);
    yield* page.call("docComment", { text });
    const discussion = yield* readUntil(page, readDiscussion(page, file), (read) =>
      read.comments.some((comment) => comment.text === text),
    );
    const posted = discussion.comments.find((comment) => comment.text === text);
    return {
      commented: posted !== undefined,
      quote: posted?.quote ?? input.find,
      matches: found.count,
      ms: (yield* Clock.currentTimeMillis) - started,
    };
  }

  const text = yield* needs("text");
  yield* page.call("docReply", { comment: input.find, text });
  const discussion = yield* readUntil(page, readDiscussion(page, file), (read) =>
    read.comments.some((comment) => comment.replies.some((reply) => reply.text === text)),
  );
  const thread = discussion.comments.find((comment) =>
    comment.replies.some((reply) => reply.text === text),
  );
  return {
    replied: thread !== undefined,
    comment: thread?.text ?? input.find,
    ms: (yield* Clock.currentTimeMillis) - started,
  };
});

export const runMenu = Effect.fn("GoogleTools.runMenu")(function* (
  page: GooglePage,
  input: { readonly command: string; readonly select?: string | undefined },
) {
  const file = yield* openFile(page);
  if (input.select !== undefined && file.kind === "document") {
    const found = yield* page.call<{ count: number }>("docFind", { text: input.select });
    if (found.count === 0) return yield* failure(`"${input.select}" is not in the document.`);
  }
  const result = yield* page.call<{ ran: boolean; options?: string[] }>("menu", {
    name: input.command,
    ...(input.select !== undefined && file.kind === "spreadsheets" ? { range: input.select } : {}),
  });
  return result.ran
    ? { ran: true, command: input.command }
    : {
        ran: false,
        options: result.options ?? [],
        note: "No menu item has that exact name; nothing ran. Pick one of options.",
      };
});

export const nameVersion = Effect.fn("GoogleTools.nameVersion")(function* (
  page: GooglePage,
  name: string,
) {
  yield* openFile(page);
  const result = yield* page.call<{ named?: string; existing?: string }>("nameVersion", { name });
  return result.named !== undefined
    ? { named: result.named }
    : {
        named: false,
        existing: result.existing,
        note: "The current version already has this name, which still marks a restore point. It was left as is.",
      };
});
