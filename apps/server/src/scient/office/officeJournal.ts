// oxlint-disable effecttsgo/node-builtin-import -- each answer is on disk before anyone hears it.
import * as NodeBuffer from "node:buffer";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { OfficeLogEntry, OfficeRecord } from "@scientfactory/scient-office";

/** What is on disk beside an open document, enough to rebuild it after a crash. */
export interface OfficeJournal {
  /** What can be read, in order. After damage, some of it may build on what is lost. */
  readonly record: OfficeRecord;
  readonly documentId: string;
  /** The file as Scient last read or wrote it, and how many log entries it holds. */
  readonly base: Uint8Array;
  readonly savedEntries: number;
  /** A write to the file that was begun and not confirmed. */
  readonly saving: { readonly hash: string; readonly entries: number } | null;
  /** Lines that are not what was written. */
  readonly damaged: number;
  /** Whether everything that led to the saved file is as it was written. */
  readonly sound: boolean;
}

const files = (directory: string) => ({
  opening: NodePath.join(directory, "opening.docx"),
  base: NodePath.join(directory, "base.docx"),
  log: NodePath.join(directory, "log.ndjson"),
  /** The log, once the file holds more than it. */
  overtaken: NodePath.join(directory, "log.overtaken.ndjson"),
  note: NodePath.join(directory, "problem"),
});

interface Entry {
  readonly a: string;
  readonly e: OfficeLogEntry["entry"];
}
type Line =
  /** What was answered together, such as everything one command did. */
  | { readonly all: ReadonlyArray<Entry> }
  | { readonly saving: number; readonly hash: string }
  | { readonly saved: number; readonly hash: string }
  | { readonly id: string; readonly opening: string };

export const hashOf = (bytes: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

/**
 * Each line ends in a sum of itself and of the sum before it, so a line that was changed, lost or
 * moved is noticed, also when it still reads well.
 */
const SUM = 16;
const START = "0".repeat(SUM);
const sumOf = (before: string, text: string) =>
  NodeCrypto.createHash("sha256").update(before).update(text).digest("hex").slice(0, SUM);

function writeAll(file: number, data: Uint8Array) {
  for (let at = 0; at < data.length;) {
    const written = NodeFS.writeSync(file, data, at, data.length - at);
    if (written === 0) throw new Error("The disk took no more.");
    at += written;
  }
}
function writeWhole(path: string, data: Uint8Array) {
  const file = NodeFS.openSync(path, "w");
  try {
    writeAll(file, data);
    NodeFS.fsyncSync(file);
  } finally {
    NodeFS.closeSync(file);
  }
}
/** Without this a new or renamed file can be gone after a power cut. */
function keepNames(directory: string) {
  try {
    const folder = NodeFS.openSync(directory, "r");
    try {
      NodeFS.fsyncSync(folder);
    } finally {
      NodeFS.closeSync(folder);
    }
  } catch {
    // Not every system can.
  }
}

/** Adds lines, all or none. */
function append(directory: string, lines: ReadonlyArray<Line>) {
  const path = files(directory).log;
  const log = NodeFS.openSync(path, NodeFS.existsSync(path) ? "r+" : "w+");
  try {
    let { size } = NodeFS.fstatSync(log);
    const end = NodeBuffer.Buffer.alloc(Math.min(size, SUM + 1));
    NodeFS.readSync(log, end, 0, end.length, size - end.length);
    let before = size === 0 ? START : end.toString("latin1", 0, SUM);
    if (size > 0 && end.at(-1) !== 0x0a) {
      // A stop cut the last line short. Nobody was told that it is there.
      const whole = NodeFS.readFileSync(path);
      size = whole.lastIndexOf(0x0a) + 1;
      before = size === 0 ? START : whole.toString("latin1", size - 1 - SUM, size - 1);
    }
    const text = lines.map((line) => {
      const json = JSON.stringify(line);
      before = sumOf(before, json);
      return `${json}\t${before}\n`;
    });
    try {
      NodeFS.ftruncateSync(log, size);
      const data = NodeBuffer.Buffer.from(text.join(""));
      for (let at = 0; at < data.length;) {
        const written = NodeFS.writeSync(log, data, at, data.length - at, size + at);
        if (written === 0) throw new Error("The disk took no more.");
        at += written;
      }
      NodeFS.fsyncSync(log);
    } catch (cause) {
      NodeFS.ftruncateSync(log, size);
      throw cause;
    }
  } finally {
    NodeFS.closeSync(log);
  }
}

export function startJournal(
  directory: string,
  documentId: string,
  record: OfficeRecord,
  base: Uint8Array,
  savedEntries = 0,
) {
  const note = journalNote.read(directory);
  NodeFS.rmSync(directory, { recursive: true, force: true });
  NodeFS.mkdirSync(directory, { recursive: true });
  journalNote.write(directory, note);
  const to = files(directory);
  writeWhole(to.opening, record.opening);
  writeWhole(to.base, base);
  // The log makes the journal count, so it comes last.
  append(directory, [
    { id: documentId, opening: hashOf(record.opening) },
    ...(record.log.length === 0 ? [] : [lineOf(record.log)]),
    { saved: savedEntries, hash: hashOf(base) },
  ]);
  keepNames(directory);
}
/** Puts a journal that cannot be trusted aside, for someone to look at. */
export function setJournalAside(directory: string, now: number): string {
  const aside = `${directory}.damaged-${now}`;
  NodeFS.renameSync(directory, aside);
  return aside;
}

const lineOf = (entries: ReadonlyArray<OfficeLogEntry>): Line => ({
  all: entries.map(({ actor, entry }) => ({ a: actor, e: entry })),
});
/** Each group was answered together, and is there as a whole or not at all. */
export const journalEntries = (
  directory: string,
  ...groups: ReadonlyArray<ReadonlyArray<OfficeLogEntry>>
) =>
  append(
    directory,
    groups.filter((group) => group.length > 0).map((group) => lineOf(group)),
  );

/** Says what is about to be written, so that after a crash it is not taken for someone else's. */
export const journalSaving = (directory: string, bytes: Uint8Array, entries: number) =>
  append(directory, [{ saving: entries, hash: hashOf(bytes) }]);

export function journalSaved(directory: string, base: Uint8Array, entries: number) {
  const to = files(directory);
  writeWhole(`${to.base}.new`, base);
  NodeFS.renameSync(`${to.base}.new`, to.base);
  keepNames(directory);
  append(directory, [{ saved: entries, hash: hashOf(base) }]);
}

/**
 * The file holds edits the log could not take. A log that knows less than the file must not be
 * read again, or it would put less over it. Renaming needs no room on a full disk.
 */
export function journalOvertaken(directory: string) {
  const { log, overtaken } = files(directory);
  if (NodeFS.existsSync(log)) NodeFS.renameSync(log, overtaken);
}
/** The log can be written again, and is about to be complete. */
export function journalCaughtUp(directory: string) {
  const { log, overtaken } = files(directory);
  if (NodeFS.existsSync(overtaken)) NodeFS.renameSync(overtaken, log);
}
/**
 * What went wrong, remembered over a restart. `unwritten`: the disk refused, perhaps also this
 * note's one word, which is why an empty note means the same.
 */
export type OfficeJournalNote = "unwritten" | "unreadable";
export const journalNote = {
  read(directory: string): OfficeJournalNote | null {
    const { note } = files(directory);
    if (!NodeFS.existsSync(note)) return null;
    return NodeFS.readFileSync(note, "utf8") === "unreadable" ? "unreadable" : "unwritten";
  },
  write(directory: string, now: OfficeJournalNote | null) {
    const { note } = files(directory);
    try {
      if (now === null) NodeFS.rmSync(note, { force: true });
      else NodeFS.writeFileSync(note, now);
    } catch {
      // The disk may not even have room for this.
    }
  },
};

/** Each line, or null for one that is not what was written. */
function* linesIn(log: string): Generator<Line | null> {
  const lines = NodeFS.readFileSync(log, "utf8").split("\n");
  // A stop can cut the last line short; its sender never heard it was accepted.
  lines.pop();
  let before = START;
  for (const text of lines) {
    const tab = text.length - SUM - 1;
    const [json, sum] = [text.slice(0, Math.max(tab, 0)), text.slice(tab + 1)];
    const good = text[tab] === "\t" && sumOf(before, json) === sum;
    before = sum;
    yield good ? (JSON.parse(json) as Line) : null;
  }
}

/**
 * Whether a journal of Scient's first Word editor has edits that are not in the file. That editor
 * is gone and nothing here reads its edits, so whoever opens the file has to hear of them.
 */
export function hasEarlierEdits(directory: string, file: Uint8Array): boolean {
  if (journalNote.read(directory) !== null) return true;
  const { log } = files(directory);
  if (!NodeFS.existsSync(log)) return false;
  let [entries, saved] = [0, 0];
  for (const line of linesIn(log)) {
    if (line === null) return true;
    if ("all" in line) entries += line.all.length;
    else if ("saved" in line) saved = line.saved;
    // It stopped right after writing the file.
    else if ("saving" in line && line.hash === hashOf(file)) saved = line.saving;
  }
  return entries > saved;
}

export function readJournal(directory: string): OfficeJournal | null {
  const from = files(directory);
  if (!NodeFS.existsSync(from.log)) return null;
  const log: OfficeLogEntry[] = [];
  let documentId: string | undefined;
  let opening: string | undefined;
  let saved: { readonly entries: number; readonly hash: string } | null = null;
  let saving: OfficeJournal["saving"] = null;
  let damaged = 0;
  let sound = true;
  for (const line of linesIn(from.log)) {
    if (line === null) damaged += 1;
    else if ("id" in line) {
      documentId = line.id;
      opening = line.opening;
    } else if ("all" in line) for (const { a, e } of line.all) log.push({ actor: a, entry: e });
    else {
      const entries = "saving" in line ? line.saving : line.saved;
      // It counts entries this log does not have, or not in their places.
      const known = damaged === 0 && entries <= log.length;
      if ("saving" in line) saving = known ? { hash: line.hash, entries } : null;
      else {
        // A completed save supersedes the preceding intent. Only a trailing intent needs recovery.
        saving = null;
        sound &&= known;
        saved = { entries, hash: line.hash };
      }
    }
  }
  const [first, base] = [from.opening, from.base].map((path) =>
    NodeFS.existsSync(path) ? new Uint8Array(NodeFS.readFileSync(path)) : new Uint8Array(),
  ) as [Uint8Array, Uint8Array];
  // A stop between the two leaves the new base without the line that says so.
  const pending = saving as OfficeJournal["saving"];
  if (pending !== null && pending.hash === hashOf(base)) saved = pending;
  return {
    documentId: documentId ?? "",
    savedEntries: Math.min(saved?.entries ?? 0, log.length),
    saving,
    damaged,
    sound:
      sound &&
      documentId !== undefined &&
      saved !== null &&
      hashOf(first) === opening &&
      hashOf(base) === saved.hash,
    base,
    record: { opening: first, log },
  };
}
