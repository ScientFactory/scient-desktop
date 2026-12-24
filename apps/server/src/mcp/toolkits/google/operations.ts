import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";

import { columnName, rangeRef, type RangeAddress } from "./a1.ts";
import {
  anchorTail,
  checkInsertion,
  contentLines,
  htmlTextLines,
  markdownLines,
  occurrences,
  readDocDiscussion,
  replaceOccurrence,
  textExportLines,
  type DocComment,
  type DocReply,
  type DocSuggestion,
} from "./docDiscussion.ts";
import { PAGE_ARGUMENT_BUDGET, type PageOperation } from "./pageScripts.ts";
import {
  appendedRows,
  compareReads,
  describeSheet,
  pageWrites,
  planAddresses,
  planWrite,
  verifyByKey,
  type KeyCheck,
  type ReadComparison,
  type WriteRequest,
} from "./sheetPlan.ts";
import { GoogleToolError } from "./GoogleToolError.ts";
import { readXlsx, type Worksheet } from "./xlsx.ts";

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
const INLINE_LIMIT = 40_000;
const CHUNK = 60_000;
const READ_BACK_TRIES = 4;
const READ_BACK_PAUSE_MS = 2_500;

interface PageInfo {
  readonly url: string;
  readonly title: string;
  readonly editor?: boolean;
  /** The start of the page's visible text, to tell what Google shows instead of an editor. */
  readonly page?: string;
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

const openFile = Effect.fn("GoogleTools.openFile")(function* (page: GooglePage) {
  const info = yield* page.call<PageInfo>("info");
  const url = new URL(info.url);
  const shown = info.page ?? "";
  const account = /signed in as\s+(\S+@\S+)/i.exec(shown)?.[1];
  if (url.hostname === "accounts.google.com")
    return yield* failure(
      "This tab shows Google's sign-in page, not the file. Sign in (or ask the person to) in this profile, or open the file in a profile that is signed in.",
    );
  if (
    /access denied|access required/i.test(info.title) ||
    /you need access|request access|you need permission/i.test(shown.slice(0, 200))
  )
    return yield* failure(
      `This tab shows Google's access-denied page${account ? ` for ${account}` : ""}, not the file. Open it in a profile or account that has access (scient_account_find_profile can find one).`,
    );
  const match =
    /^(.*?\/(spreadsheets|document|presentation)(?:\/u\/\d+)?\/d\/([A-Za-z0-9_-]+))/.exec(
      url.pathname,
    );
  if (url.hostname !== "docs.google.com" || !match)
    return yield* failure(
      `The tab shows ${info.url}, not a Google Docs, Sheets or Slides file. Open the file with preview_open first.`,
    );
  if (info.editor === false)
    return yield* failure(
      `This tab shows "${info.title}", not an open Google editor${shown ? `: ${shown.slice(0, 120)}` : ""}. Open the file with preview_open and wait for it to load.`,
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

interface FilterColumn {
  readonly column: string;
  readonly condition: string;
  readonly args?: ReadonlyArray<string>;
  readonly hidden: ReadonlyArray<string>;
}

/** Room for one call's arguments besides its blocks: sheet name, clear range, JSON framing. */
const CALL_OVERHEAD = 2_000;

// A timed-out evaluation may still be a browser job. Never race it with a second
// edit, cleanup or a read that could misreport the final state.
const stopOnTimeout = (source: GooglePage): GooglePage => {
  let pending: GoogleToolError | undefined;
  return {
    ...source,
    call: <A>(op: PageOperation, args?: unknown, timeoutMs?: number) =>
      Effect.suspend(() =>
        pending
          ? Effect.fail(pending)
          : source.call<A>(op, args, timeoutMs).pipe(
              Effect.mapError((error) => {
                if (
                  !/keeps running|jobId|timed out|timeout|did not finish within/i.test(
                    error.message,
                  )
                )
                  return error;
                pending = failure(
                  "The outcome is unknown. Do not retry before checking the file. " + error.message,
                );
                return pending;
              }),
            ),
      ),
  };
};

export const writeSheet = Effect.fn("GoogleTools.writeSheet")(function* (
  source: GooglePage,
  input: WriteRequest & {
    readonly sheet?: string | undefined;
    readonly dryRun?: boolean | undefined;
  },
) {
  const page = stopOnTimeout(source);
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
  const planned = (worksheet: Worksheet) =>
    Effect.try({
      try: () => planWrite(worksheet, input),
      catch: (cause) => failure(cause instanceof Error ? cause.message : String(cause)),
    });
  const plan = yield* planned(sheet);
  const appended = appendedRows(sheet, plan);
  // Everything to paste is split and packed now, so a value too large stops the write here.
  const writes = yield* Effect.try({
    try: () => pageWrites(sheet, plan, appended, PAGE_ARGUMENT_BUDGET - CALL_OVERHEAD),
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
    ...(appended.length > 0
      ? {
          added: appended.map((row) => ({
            row: row.row,
            key: row.key,
            ...(plan.templateRow ? { formattedLike: plan.templateRow } : {}),
            cells: Object.fromEntries(
              row.cells
                .filter((cell) => cell.value !== null || cell.given)
                .map((cell) => [cell.cell, cell.value]),
            ),
          })),
        }
      : {}),
    unchanged: plan.unchanged,
    ...(resetFilter
      ? {
          filter: `The filter on ${rangeRef(filter!)} ${hiddenTargets.length > 0 ? `hides target rows ${hiddenTargets.join(", ")}` : "does not cover the new rows"}; the write turns it off and back on${filterAfter !== filter ? ` over ${rangeRef(filterAfter!)}` : ""} with the same hidden values. A filter by condition stops the write before any change.`,
        }
      : {}),
  };
  if (input.dryRun || (plan.changes.length === 0 && plan.added.length === 0))
    return { ...summary, written: false };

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

  // What the write has changed so far, so cleanup undoes exactly that, however the write ends.
  // Each flag is set before the step that may change the sheet: a step that fails halfway still
  // gets undone, and undoing a step that didn't happen is harmless. The scratch area is the
  // page's to clear: it records what it pasted there and clears only cells still holding that.
  const state = {
    shownColumns: [] as number[],
    filterRemoved: false,
    scratchSent: false,
    criteria: [] as ReadonlyArray<FilterColumn>,
  };
  // Names this write's scratch record in the page; unique per write, not secret.
  const scratchId = `${started}-${yield* Random.nextInt}`;
  const unrestored: string[] = [];
  const columnLetters = Array.from(
    { length: filter ? filter.right - filter.left + 1 : 0 },
    (_, index) => columnName(filter!.left + index),
  );
  const restoreFilter = Effect.gen(function* () {
    if (!state.filterRemoved) return;
    const wanted = state.criteria.filter((column) => column.hidden.length > 0);
    const restored = yield* page.call<{ unrestored: string[] }>(
      "filterCreate",
      { sheet: sheetName, range: rangeRef(filterAfter!), row: filter!.top, columns: wanted },
      60_000,
    );
    unrestored.push(...restored.unrestored);
    // Read the filter back: every value hidden before is hidden again.
    const now = yield* page.call<FilterColumn[]>(
      "filterRead",
      { sheet: sheetName, row: filter!.top, columns: columnLetters },
      60_000,
    );
    for (const column of wanted) {
      const hiddenNow = new Set(now.find((other) => other.column === column.column)?.hidden ?? []);
      for (const value of column.hidden)
        if (
          !hiddenNow.has(value) &&
          !restored.unrestored.some((line) => line.startsWith(`${column.column}: ${value}`))
        )
          unrestored.push(`${column.column}: ${value}`);
    }
    state.filterRemoved = false;
  });
  const clearScratch = Effect.gen(function* () {
    if (!state.scratchSent || !writes.scratch) return;
    const cleared = yield* page.call<{ known: boolean; left: ReadonlyArray<string> }>(
      "scratchClear",
      { scratchId },
      60_000,
    );
    state.scratchSent = false;
    if (!cleared.known)
      notRestored.push(
        `Clearing the scratch area: the page no longer knows what it pasted (it may have reloaded); check ${rangeRef(writes.scratch)} by hand.`,
      );
    for (const line of cleared.left) notRestored.push(`Clearing the scratch area: left ${line}`);
  });
  const rehide = Effect.gen(function* () {
    if (state.shownColumns.length === 0) return;
    yield* page.call("columnsHide", {
      sheet: sheetName,
      columns: state.shownColumns.map(columnName),
    });
    state.shownColumns = [];
  });
  // Each cleanup step runs even if another fails; what it couldn't do is reported, never hidden.
  const notRestored: string[] = [];
  const attemptStep = (what: string, step: Effect.Effect<unknown, GoogleToolError>) =>
    step.pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          notRestored.push(`${what}: ${Cause.prettyErrors(cause)[0]?.message ?? "failed"}`);
        }),
      ),
    );
  // The person's selection and open tab hold no data: failing to put them back is reported,
  // but doesn't undo `written`, which would invite retrying a write that landed and checked out.
  let viewNotRestored: string | undefined;
  const view = file.sheet;
  const cleanup = Effect.all(
    [
      attemptStep("Clearing the scratch area", clearScratch),
      attemptStep("Restoring the filter", timed("filterCreate", restoreFilter)),
      attemptStep("Hiding the columns again", timed("hideColumns", rehide)),
      view
        ? page.call("sheetRestoreView", { sheet: view.active, selection: view.selection }).pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => {
                viewNotRestored = `Could not select ${view.selection} on tab ${view.active} again: ${Cause.prettyErrors(cause)[0]?.message ?? "failed"}`;
              }),
            ),
          )
        : Effect.void,
    ],
    { discard: true },
  );

  // Columns a person hid stay reachable only while shown.
  // The key column too: each call reads it just before pasting.
  const touched = new Set([...writes.columns, plan.keyColumn]);
  if (resetFilter) for (let col = filter!.left; col <= filter!.right; col++) touched.add(col);
  const hiddenTouched = [...touched]
    .filter((col) => sheet.hiddenColumns.has(col))
    .toSorted((a, b) => a - b);

  const write = Effect.gen(function* () {
    if (hiddenTouched.length > 0) {
      state.shownColumns = hiddenTouched;
      yield* timed(
        "showColumns",
        page.call("columnsShow", {
          sheet: sheetName,
          spans: hiddenTouched.map(
            (col) => `${columnName(Math.max(0, col - 1))}1:${columnName(col + 1)}1`,
          ),
        }),
      );
    }
    if (resetFilter) {
      state.criteria = yield* timed(
        "filterRead",
        page.call<FilterColumn[]>(
          "filterRead",
          { sheet: sheetName, row: filter!.top, columns: columnLetters },
          60_000,
        ),
      );
      // A condition can't be rebuilt from the menu reliably, so leave such a filter as it is.
      const conditions = state.criteria.filter((column) => column.condition !== "");
      if (conditions.length > 0)
        return yield* failure(
          `Nothing was written: the filter on ${rangeRef(filter!)} hides target rows and filters by condition (${conditions
            .map(
              (column) =>
                `${column.column}: ${column.condition}${column.args?.length ? ` ${column.args.join(", ")}` : ""}`,
            )
            .join(
              "; ",
            )}), which the tool can't put back after turning the filter off. Ask the person, then remove or change the filter (google_menu "Remove filter") and write again.`,
        );
      state.filterRemoved = true;
      yield* timed(
        "filterRemove",
        page.call("filterRemove", {
          sheet: sheetName,
          cell: `${columnName(filter!.left)}${filter!.top}`,
        }),
      );
    }
    // Steps above took time: make sure every key and header is still where the plan put it.
    if (hiddenTouched.length > 0 || resetFilter) {
      const now = (yield* readWorkbook(page, file)).sheets.find(
        (candidate) => candidate.name === sheetName,
      );
      const replanned = now ? yield* planned(now) : undefined;
      if (!replanned || planAddresses(replanned) !== planAddresses(plan))
        return yield* failure(
          "Nothing was written: the sheet changed while the write was being prepared (rows moved, or the tab or a header changed). Read it again and retry.",
        );
    }
    for (const { blocks } of writes.calls) {
      if (blocks.some((block) => block.scratch !== undefined)) state.scratchSent = true;
      yield* timed(
        "paste",
        page.call(
          "sheetWrite",
          { sheet: sheetName, blocks, ...(writes.scratch ? { scratchId } : {}) },
          60_000,
        ),
      );
    }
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
  });
  // Cleanup runs however the write ends: failure, defect or interruption.
  const exit = yield* Effect.exit(write.pipe(Effect.ensuring(cleanup)));
  // Keep a manual recovery record even when the tab is no longer available.
  if (state.filterRemoved) {
    for (const { column, hidden } of state.criteria)
      for (const value of hidden)
        if (!unrestored.includes(column + ": " + value)) unrestored.push(column + ": " + value);
    notRestored.push(
      "Check the filter on " + rangeRef(filterAfter!) + " and reapply the original hidden values.",
    );
  }
  if (state.shownColumns.length)
    notRestored.push("Check hidden columns " + state.shownColumns.map(columnName).join(", "));
  if (state.scratchSent && writes.scratch)
    notRestored.push(
      "Check scratch cells " + rangeRef(writes.scratch) + " before clearing any temporary data.",
    );
  const failedWith = Exit.isFailure(exit)
    ? (Cause.prettyErrors(exit.cause)[0]?.message ?? "The write stopped.")
    : undefined;
  const nothingWritten = failedWith?.startsWith("Nothing was written") === true;

  // Sheets saves a moment after the edit; read back until every key holds its values.
  const targetCells = new Set([
    ...plan.changes.map((change) => change.cell),
    ...appended.flatMap((row) => row.cells.map((cell) => cell.cell)),
  ]);
  let comparison: ReadComparison | undefined;
  let verified: KeyCheck | undefined;
  // A read that fails still returns what the write and its cleanup did.
  let readBackError: string | undefined;
  const readStarted = yield* Clock.currentTimeMillis;
  for (let tries = 0; tries < READ_BACK_TRIES; tries++) {
    yield* Effect.sleep(page.readBackPauseMs ?? READ_BACK_PAUSE_MS);
    const read = yield* Effect.exit(readWorkbook(page, file));
    if (Exit.isFailure(read)) {
      readBackError = `Reading the sheet back failed: ${Cause.prettyErrors(read.cause)[0]?.message ?? "no answer"}`;
      if (failedWith !== undefined) break;
      continue;
    }
    readBackError = undefined;
    const after = read.value;
    comparison = compareReads(before, after, {
      sheet: sheetName,
      cells: targetCells,
      filter: nothingWritten ? (filter ?? null) : (filterAfter ?? null),
    });
    verified = verifyByKey(after, sheetName, input, plan.headerRow, appended);
    // After a failure one read shows where things stand; waiting won't fix the target.
    if (
      (verified.mismatches.length === 0 && verified.problems.length === 0) ||
      failedWith !== undefined
    )
      break;
  }
  timing.readBack = (yield* Clock.currentTimeMillis) - readStarted;
  const { outside, structure } = comparison ?? { outside: [], structure: [] };
  const { mismatches, problems } = verified ?? { mismatches: [], problems: [] };
  return {
    ...summary,
    written:
      failedWith === undefined &&
      readBackError === undefined &&
      verified !== undefined &&
      mismatches.length === 0 &&
      problems.length === 0 &&
      notRestored.length === 0 &&
      unrestored.length === 0 &&
      !structure.some(
        (line) => line.startsWith(`${sheetName}: `) || line === `Tab ${sheetName} is gone.`,
      ),
    ...(notRestored.length > 0
      ? {
          notRestored,
          restoreNote:
            "The write could not put these back as they were. Fix them by hand or tell the person.",
        }
      : {}),
    ...(failedWith ? { error: failedWith } : {}),
    ...(readBackError ? { readBackError } : {}),
    ...(viewNotRestored ? { viewNotRestored } : {}),
    ...(problems.length > 0 && !nothingWritten ? { problems } : {}),
    ...(mismatches.length > 0 && !nothingWritten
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
    comments: discussion.comments.map(({ at: _at, ...comment }) => comment),
    suggestions: discussion.suggestions,
    ...(discussion.suggestions.length > 0
      ? {
          note: "The Markdown shows suggested insertions and deletions together; suggestions lists them separately. Comment quotes use the text before pending changes.",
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
  source: GooglePage,
  input: DocEditInput,
) {
  const page = stopOnTimeout(source);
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
        const found = yield* page.call<{ count: number; current: number }>("docFind", {
          text: anchor.tail,
        });
        if (found.count !== 1 || found.current !== 1)
          return yield* failure(
            found.count === 1
              ? "The end of the anchor paragraph was found but could not be selected; nothing was typed."
              : `The end of the anchor paragraph matched ${found.count} times in the editor.`,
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
    // Content ending in a list or table leaves the paragraph Enter made. Only once the new text
    // is verified in place, put the cursor at the end of its last paragraph, found again by a
    // unique tail, and join the empty paragraph with a forward delete.
    let blankLeft = check.trailingBlank && !input.suggest;
    if (blankLeft && check.problems.length === 0) {
      const last = contentLines([check.added.at(-1)!]).at(-1);
      const unique = last !== undefined && occurrences(contentLines(after).join("\n"), last) === 1;
      const found = unique
        ? yield* page.call<{ count: number; current: number }>("docFind", { text: last })
        : undefined;
      if (found?.count === 1 && found.current === 1) {
        yield* page.press("ArrowRight");
        yield* page.press("Delete");
        const length = after.length;
        after = yield* readUntil(page, readLines, (lines) => lines.length < length);
        check = checkInsertion(before, after, anchor.tail, inserted);
        blankLeft = check.trailingBlank;
      }
    }
    return {
      inserted: check.problems.length === 0,
      after: anchor.paragraph,
      addedLines: check.added.slice(0, 40),
      ...(check.problems.length > 0
        ? {
            problems: check.problems,
            note: "The insertion may be misplaced. Check the document before retrying. Undo only if this is still the last edit.",
          }
        : {}),
      ...(check.ambiguousBlankLines && check.problems.length === 0
        ? {
            note: "The export shows extra blank lines after the inserted text. They were left untouched.",
          }
        : {}),
      ...(blankLeft && check.problems.length === 0
        ? { note: "An empty paragraph follows the new text." }
        : {}),
      ...(input.suggest ? { suggested: true } : {}),
      ms: (yield* Clock.currentTimeMillis) - started,
    };
  }

  const occurrence = input.occurrence ?? 1;
  const suggestionKey = (suggestion: DocSuggestion) =>
    [
      suggestion.kind,
      suggestion.author,
      suggestion.date,
      suggestion.text,
      suggestion.replaces,
      suggestion.after,
    ].join("\u0000");
  const commentKey = (comment: DocReply) =>
    [comment.author, comment.date, comment.text].join("\u0000");

  if (input.action === "replace") {
    const text = input.text ?? "";
    if (input.suggest) {
      const prior = yield* readDiscussion(page, file);
      const previous = new Set(prior.suggestions.map(suggestionKey));
      const result = yield* inMode(
        page.call<{ count: number; replaced: number }>("docReplace", {
          text: input.find,
          replacement: text,
          expectedCount: occurrences(prior.body, input.find),
          occurrence: input.occurrence,
          all: input.all,
        }),
      );
      if (result.replaced === 0)
        return yield* failure(
          result.count === 0
            ? `"${input.find}" is not in the document.`
            : `Match ${occurrence} of ${result.count} was not found.`,
        );
      // Only suggestions this edit created count, and they must replace exactly `find`.
      const fresh = (read: { suggestions: ReadonlyArray<DocSuggestion> }) =>
        read.suggestions.filter(
          (suggestion) =>
            !previous.has(suggestionKey(suggestion)) &&
            (text === ""
              ? suggestion.kind === "delete" && suggestion.text === input.find
              : suggestion.kind === "replace" &&
                suggestion.text === text &&
                suggestion.replaces === input.find),
        );
      const discussion = yield* readUntil(
        page,
        readDiscussion(page, file),
        (read) => fresh(read).length >= result.replaced,
      );
      const found = fresh(discussion);
      return {
        replaced: result.replaced,
        matches: result.count,
        suggested: found.length === result.replaced,
        suggestions: found,
        ms: (yield* Clock.currentTimeMillis) - started,
      };
    }
    const readBody = readText(page, file).pipe(
      Effect.map((raw) => textExportLines(raw).join("\n")),
    );
    const body = yield* readBody;
    const expected = replaceOccurrence(body, input.find, text, input.all ? "all" : occurrence);
    if (expected === body)
      return yield* failure(
        occurrences(body, input.find) === 0
          ? `"${input.find}" is not in the document.`
          : `Match ${occurrence} of ${occurrences(body, input.find)} was not found.`,
      );
    const result = yield* page.call<{ count: number; replaced: number }>("docReplace", {
      text: input.find,
      replacement: text,
      expectedCount: occurrences(body, input.find),
      occurrence: input.occurrence,
      all: input.all,
    });
    if (result.replaced === 0)
      return yield* failure(
        result.count === 0
          ? `"${input.find}" is not in the document.`
          : `Match ${occurrence} of ${result.count} was not found.`,
      );
    // The whole document must read as before with exactly the requested matches replaced.
    const now = yield* readUntil(page, readBody, (read) => read === expected);
    return {
      replaced: result.replaced,
      matches: result.count,
      verified: now === expected,
      ...(now === expected
        ? {}
        : {
            note: "The document does not read as expected after the replacement; read it again with google_doc_read.",
          }),
      ms: (yield* Clock.currentTimeMillis) - started,
    };
  }

  if (input.action === "comment") {
    const text = yield* needs("text");
    const prior = yield* readDiscussion(page, file);
    const previous = new Set(prior.comments.map(commentKey));
    const found = yield* page.call<{ count: number; current: number }>("docFind", {
      text: input.find,
      occurrence: input.occurrence,
    });
    if (found.count === 0) return yield* failure(`"${input.find}" is not in the document.`);
    if (found.current !== occurrence)
      return yield* failure(
        `"${input.find}" occurs ${found.count} times; match ${occurrence} could not be selected, so nothing was commented.`,
      );
    const expectedCount = occurrences(prior.body, input.find);
    if (found.count !== expectedCount)
      return yield* failure(
        `The editor found ${found.count} matches but the export had ${expectedCount}. Check pending suggestions and case. Nothing was commented.`,
      );
    yield* page.call("docComment", { text });
    const fresh = (read: { comments: ReadonlyArray<DocComment> }) =>
      read.comments.filter(
        (comment) => comment.text === text && !previous.has(commentKey(comment)),
      );
    const discussion = yield* readUntil(
      page,
      readDiscussion(page, file),
      (read) => fresh(read).length > 0,
    );
    const posted = fresh(discussion)[0];
    // The anchor must be the requested match: its text, and the right number of matches before it.
    const anchoredAt =
      posted?.at === undefined
        ? undefined
        : occurrences(discussion.body.slice(0, posted.at), input.find) + 1;
    const placed =
      posted?.quote === input.find && (anchoredAt === undefined || anchoredAt === occurrence);
    return {
      commented: posted !== undefined && placed,
      quote: posted?.quote ?? null,
      ...(anchoredAt === undefined ? {} : { occurrence: anchoredAt }),
      matches: found.count,
      ...(posted && !placed
        ? {
            note: `The comment was posted on "${posted.quote}"${anchoredAt ? ` (match ${anchoredAt})` : ""}, not match ${occurrence} of "${input.find}".`,
          }
        : {}),
      ms: (yield* Clock.currentTimeMillis) - started,
    };
  }

  const text = yield* needs("text");
  const open = (yield* readDiscussion(page, file)).comments.filter(
    (comment) => !comment.resolved && comment.text.includes(input.find),
  );
  if (open.length !== 1)
    return yield* failure(
      open.length === 0
        ? `No open comment reads "${input.find}".`
        : `${open.length} open comments read "${input.find}"; quote more of the one to reply to.`,
    );
  const target = open[0]!;
  const repliesBefore = target.replies.filter((reply) => reply.text === text).length;
  yield* page.call("docReply", { comment: input.find, text });
  const thread = (read: { comments: ReadonlyArray<DocComment> }) =>
    read.comments.find((comment) => commentKey(comment) === commentKey(target));
  const replied = (read: { comments: ReadonlyArray<DocComment> }) =>
    (thread(read)?.replies.filter((reply) => reply.text === text).length ?? 0) > repliesBefore;
  const discussion = yield* readUntil(page, readDiscussion(page, file), replied);
  return {
    replied: replied(discussion),
    comment: target.text,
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
