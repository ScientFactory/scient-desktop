// oxlint-disable effecttsgo/node-builtin-import -- a document is held as its bytes, keyed by size and mtime.
import * as NodeBuffer from "node:buffer";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { WorkspaceScope } from "@scientfactory/operations";
import type {
  AgentCall,
  AgentDesk,
  AgentDone,
  MergeConflict,
  OfficeActor,
  OfficeAgentEdit,
  OfficeAgentEditOptions,
  OfficeDocument,
  OfficeLogEntry,
  OfficeNews,
  Said,
  WordParagraph,
} from "@scientfactory/scient-office";
import {
  type OfficeConnectInput,
  OfficeError,
  type OfficeEvent,
  OfficeProblem,
  type OfficeSendInput,
  type OfficeStatus,
  type WordPanel,
} from "@t3tools/contracts/scientOffice";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { bytesRevision } from "../workspace/RetainedFileMutation.ts";
import {
  hasEarlierEdits,
  hashOf,
  journalCaughtUp,
  journalEntries,
  journalNote,
  journalOvertaken,
  journalSaved,
  journalSaving,
  type OfficeJournal,
  type OfficeJournalNote,
  readJournal,
  setJournalAside,
  startJournal,
} from "./officeJournal.ts";

type WordEngine = typeof import("./wordEngine.ts");

/** Typing settles for this long before the file is written, and never waits longer than the second. */
const SAVE_QUIET_MS = 1_000;
const SAVE_LATEST_MS = 10_000;
/** How often an open document looks for saves due and for changes made outside. */
const TICK_MS = 500;
/** The last letters of a window can come after its line is gone. */
const LAST_LETTERS_MS = 5_000;

const fail = (message: string, code?: string) =>
  new OfficeError({ message, ...(code !== undefined && { code }) });
const isReadOnly = (cause: unknown): boolean =>
  typeof cause === "object" &&
  cause !== null &&
  (["EACCES", "EPERM", "EROFS"].includes(String((cause as { code?: unknown }).code)) ||
    ("cause" in cause && isReadOnly(cause.cause)));
/** Why the file was not written, for usage reports. */
const writeProblem = (cause: { readonly _tag: string }): OfficeProblem =>
  cause._tag === "WorkspaceFileRevisionConflictError" ||
  cause._tag === "WorkspaceFileTargetChangedError"
    ? "changed"
    : isReadOnly(cause)
      ? "read-only"
      : "not-written";
const isOfficeProblem = Schema.is(OfficeProblem);
const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const base64 = (bytes: Uint8Array) => NodeBuffer.Buffer.from(bytes).toString("base64");
const NOTES: Record<OfficeJournalNote, string> = {
  unreadable:
    "Some changes made before Scient last stopped could not be read, and are not in this document.",
  unwritten: "The last changes before Scient stopped could not all be kept.",
};

interface OfficeAddress {
  readonly cwd: string;
  readonly path: string;
}

export interface WordContextScope extends Omit<WorkspaceScope, "workspaceRoot"> {
  readonly cwd: string;
  readonly actor: OfficeActor;
}

const sameScope = (a: WordContextScope, b: WordContextScope) =>
  a.cwd === b.cwd &&
  a.actor === b.actor &&
  a.bindingId === b.bindingId &&
  a.authorityGeneration === b.authorityGeneration &&
  a.scopeRevision === b.scopeRevision;

/** One open editor. */
interface Client {
  readonly clientId: string;
  readonly queue: Queue.Queue<OfficeEvent>;
  /** What the document calls it. */
  window: string;
  /** What it already has of a document, or null once it was told about this one. */
  joining: { readonly documentId?: string | undefined; readonly have?: number | undefined } | null;
  /** Its cursor, for whoever opens the document next. */
  at: string | null;
  readonly root: string;
  panel: WordPanel | null;
  /** Identifies just this connection's current panel report. */
  handle: string | null;
}

interface Trouble {
  readonly message: string;
  readonly code?: string | undefined;
}

interface OpenDocument {
  readonly engine: WordEngine;
  /** The person at this computer. */
  readonly author: string;
  readonly cwd: string;
  /** The file itself, never a link to it: that can lead to another file by the time of a save. */
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly journal: string;
  /** For the file. The document itself never waits for the disk to take a whole file. */
  readonly lock: Semaphore.Semaphore;
  readonly clients: Set<Client>;
  documentId: string;
  document: OfficeDocument;
  /** What the editors have to hear, in this order. Nothing after an answer goes before it. */
  news: OfficeNews[];
  /** Answers that are not in the journal yet. What came together stays together. */
  unwritten: Array<ReadonlyArray<OfficeLogEntry>>;
  /** The journal could not be started, or the file was saved while it could not be written. */
  journalState: "good" | "unstarted" | "overtaken";
  /** The file as Scient last read or wrote it. */
  base: Uint8Array;
  mtimeMs: number;
  size: number;
  savedEntries: number;
  /** The document that is in the file. */
  savedPkg: OfficeDocument["pkg"];
  firstEditAt: number | null;
  editedAt: number;
  /** A version from outside waits for whoever is writing to pause. */
  merging: boolean;
  saveProblem: Trouble | null;
  /** Why the file could not be looked at. */
  fileProblem: Trouble | null;
  /** How long the last write of the file took. */
  saveMs: number | null;
  /** What could not be brought over from before the last stop. */
  note: OfficeJournalNote | null;
  /** Where edits of the first Word editor are that never came into this file. */
  readonly earlier: string | null;
  /** Validation faults wait for a different edit. A busy file gets a bounded retry delay. */
  retry: { entries: number; at: number; delay: number } | null;
  /** Changes made outside that did not go in, for whoever looks after the document. */
  notAdded: MergeConflict[];
  keepNext: boolean;
  /** The status the editors know. */
  told: string;
}

/**
 * The server owns each open Word file. Every editor and agent changes the one document here, one
 * at a time, and it reaches the file through the workspace's atomic write.
 */
export const makeOfficeStore = Effect.gen(function* () {
  const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const config = yield* ServerConfig.ServerConfig;
  const clock = yield* Clock.Clock;
  const now = () => clock.currentTimeMillisUnsafe();
  const scope = yield* Effect.scope;
  const documents = new Map<string, OpenDocument>();
  // The store retains opened documents. Until the first successful open neither timer has work.
  const firstDocument = yield* Deferred.make<void>();
  const opening = yield* Semaphore.make(1);
  const processes = yield* ProcessRunner.ProcessRunner;
  /** The person as they sign their other work here: by their name in Git, else on this computer. */
  const authorIn = (cwd: string) =>
    processes
      .run({
        command: "git",
        args: ["-C", cwd, "config", "user.name"],
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.map(({ stdout }) => stdout.trim()),
        Effect.orElseSucceed(() => ""),
        Effect.map((name) => name || NodeOS.userInfo().username),
      );

  // Keep the editor out of server startup and context requests with no open document.
  // Import before any journal recovery so a load failure cannot be mistaken for corrupt edits.
  let loaded: WordEngine | undefined;
  const attempt = <A>(work: (signal: AbortSignal) => Promise<A> | A, code?: OfficeProblem) =>
    Effect.tryPromise({
      try: async (signal) => work(signal),
      catch: (cause) =>
        fail(describe(cause), loaded && cause instanceof loaded.EditRefused ? cause.reason : code),
    });

  const engine = Effect.suspend(() =>
    loaded
      ? Effect.succeed(loaded)
      : attempt(async () => (loaded = await import("./wordEngine.ts"))),
  );

  // ── what the editors hear ────────────────────────────────────────────────────────────────

  const versionOf = (open: OpenDocument) => open.document.version(open.documentId);
  const statusOf = (open: OpenDocument): OfficeStatus => ({
    saved: open.document.isSameSince(open.savedEntries),
    ...problemOf(open),
    ...(open.note === "unreadable" &&
      open.fileProblem === null &&
      open.saveProblem === null && { recoveryWarning: true }),
    notAdded: open.notAdded.length,
    ...(open.saveMs !== null && { saveMs: open.saveMs }),
  });
  const problemOf = ({ fileProblem, saveProblem, note, earlier }: OpenDocument) => {
    const trouble = fileProblem ?? saveProblem;
    if (trouble !== null) {
      const { message, code } = trouble;
      return { saveProblem: message, problem: isOfficeProblem(code) ? code : ("other" as const) };
    }
    if (note !== null) return { saveProblem: NOTES[note], problem: "draft-unreadable" as const };
    return earlier === null
      ? {}
      : {
          saveProblem: `Edits made in an earlier version of Scient are not in this file. They are kept in ${earlier}.`,
        };
  };
  const tell = (open: OpenDocument, event: OfficeEvent, except?: Client) => {
    for (const client of open.clients)
      if (client !== except && client.joining === null) Queue.offerUnsafe(client.queue, event);
  };
  const tellStatus = (open: OpenDocument) => {
    const status = statusOf(open);
    const text = JSON.stringify(status);
    if (text === open.told) return;
    open.told = text;
    tell(open, { _tag: "status", status });
  };
  const answersOf = (entries: ReadonlyArray<OfficeLogEntry>, seq: number) => ({
    entries: entries.map(({ entry }) => JSON.stringify(entry)),
    seq,
  });
  /** Everything the document answered is on disk, and this editor starts from there. */
  const welcome = (open: OpenDocument, client: Client) => {
    const { documentId, have = 0 } = client.joining!;
    const { log, opening: file } = open.document.record;
    const goesOn = documentId === open.documentId && have <= log.length;
    client.joining = null;
    Queue.offerUnsafe(client.queue, {
      _tag: "opened",
      documentId: open.documentId,
      author: open.author,
      window: client.window,
      ...(goesOn ? {} : { file: base64(file) }),
      ...answersOf(log.slice(goesOn ? have : 0), log.length),
    });
    for (const { window, at } of open.clients)
      if (at !== null && window !== client.window)
        Queue.offerUnsafe(client.queue, { _tag: "presence", window, at });
  };
  /** Tells what happened, once the journal has it. An editor never knows more than the disk. */
  const publish = (open: OpenDocument) => {
    const isWritten = write(open);
    // First, so that no editor hears its edit was taken while it still believes the file is saved.
    tellStatus(open);
    while (open.news[0] !== undefined && (isWritten || open.news[0].kind === "word")) {
      const news = open.news.shift()!;
      if (news.kind === "answers") {
        tell(open, { _tag: "answers", ...answersOf(news.entries, news.seq) });
        continue;
      }
      for (const { queue, window, joining } of open.clients)
        if (window === news.window && joining === null)
          Queue.offerUnsafe(queue, { _tag: "turn", word: JSON.stringify(news.word) });
    }
    for (const client of open.clients) {
      if (client.joining === null) continue;
      if (isWritten) welcome(open, client);
      Queue.offerUnsafe(client.queue, { _tag: "status", status: statusOf(open) });
    }
  };
  const follow = (open: OpenDocument) =>
    open.document.onNews((news) => {
      open.news.push(news);
      if (news.kind !== "answers") return;
      open.unwritten.push(news.entries);
      if (!news.entries.some(({ entry }) => "effects" in entry)) return;
      open.editedAt = now();
      open.firstEditAt ??= open.editedAt;
    });

  // ── the journal ──────────────────────────────────────────────────────────────────────────

  const attemptQuietly = (work: () => void) => {
    try {
      work();
    } catch {
      // What went wrong first is what is reported.
    }
  };
  /** Whether everything is in the journal now. */
  const write = (open: OpenDocument): boolean => {
    const { journal, journalState: state } = open;
    if (open.unwritten.length === 0 && state === "good") return true;
    try {
      if (state === "unstarted")
        startJournal(journal, open.documentId, open.document.record, open.base, open.savedEntries);
      else {
        if (state === "overtaken") journalCaughtUp(journal);
        journalEntries(journal, ...open.unwritten);
        // The file was saved meanwhile, which could not be said then.
        if (state === "overtaken") journalSaved(journal, open.base, open.savedEntries);
      }
      open.unwritten = [];
      open.journalState = "good";
      return true;
    } catch (cause) {
      if (state === "overtaken") attemptQuietly(() => journalOvertaken(journal));
      open.saveProblem = { message: describe(cause), code: "not-written" };
      journalNote.write(journal, "unwritten");
      return false;
    }
  };

  /**
   * The document a journal comes to. Null when its saved part is not the file that was saved, in
   * whatever way: then the file is right, and nothing of the journal may go over it.
   */
  const replayed = (
    { record, savedEntries, base, sound }: OfficeJournal,
    { OfficeDocument }: WordEngine,
  ) => {
    if (!sound) return null;
    let document: OfficeDocument | null = null;
    try {
      document = new OfficeDocument(record.opening, record.log.slice(0, savedEntries), now);
      if (document.entries === savedEntries && document.holds(base))
        return { document, lost: document.replay(record.log.slice(savedEntries)) };
    } catch {
      // Not even that can be read.
    }
    document?.destroy();
    return null;
  };

  const load = Effect.fn("OfficeStore.load")(function* (address: OfficeAddress) {
    const target = yield* workspacePaths
      .resolveRelativePathWithinRoot({ workspaceRoot: address.cwd, relativePath: address.path })
      .pipe(Effect.mapError(() => fail("This document is outside the project.")));
    // An agent and a window can name the same folder differently.
    const absolutePath = yield* attempt(() => NodeFSP.realpath(target.absolutePath), "unavailable");
    const root = yield* attempt(() => NodeFSP.realpath(address.cwd));
    const { relativePath } = yield* workspacePaths
      .resolveRelativePathWithinRoot({
        workspaceRoot: root,
        relativePath: NodePath.relative(root, absolutePath),
      })
      .pipe(Effect.mapError(() => fail("This document is outside the project.")));
    const existing = documents.get(absolutePath);
    if (existing !== undefined) return existing;
    const word = yield* engine;
    const bytes = new Uint8Array(
      yield* attempt(() => NodeFSP.readFile(absolutePath), "unavailable"),
    );
    const state = yield* attempt(() => NodeFSP.stat(absolutePath), "unavailable");
    const name = NodeCrypto.createHash("sha256").update(absolutePath).digest("hex").slice(0, 32);
    const journal = NodePath.join(config.stateDir, "scient-word", name);
    const before = NodePath.join(config.stateDir, "scient-office", name);
    const earlier = (yield* attempt(() => hasEarlierEdits(before, bytes))) ? before : null;
    let kept = yield* attempt(() => readJournal(journal));
    if (kept?.saving != null && kept.sound && kept.saving.hash === hashOf(bytes)) {
      // Scient stopped right after writing the file: these bytes are its own.
      const { entries } = kept.saving;
      yield* attempt(() => journalSaved(journal, bytes, entries));
      kept = { ...kept, base: bytes, savedEntries: entries };
    }
    // The journal counts only if its saved part comes to the very file that was saved.
    const recovered = kept === null ? null : yield* attempt(() => replayed(kept, word));
    const whole = recovered !== null && recovered.lost === 0 && kept!.damaged === 0;
    if (kept !== null && !whole)
      yield* attempt(() => {
        setJournalAside(journal, now());
        NodeFS.mkdirSync(journal, { recursive: true });
        journalNote.write(journal, "unreadable");
      });
    const document =
      recovered?.document ??
      (yield* attempt(() => new word.OfficeDocument(bytes, [], now), "unreadable"));
    const base = recovered === null ? bytes : kept!.base;
    const same = NodeBuffer.Buffer.from(base).equals(bytes);
    const savedEntries = recovered === null ? 0 : kept!.savedEntries;
    const open: OpenDocument = {
      engine: word,
      author: yield* authorIn(address.cwd),
      cwd: address.cwd,
      relativePath,
      absolutePath,
      journal,
      lock: yield* Semaphore.make(1),
      clients: new Set(),
      documentId: whole ? kept!.documentId : NodeCrypto.randomUUID(),
      document,
      news: [],
      unwritten: [],
      journalState: whole ? "good" : "unstarted",
      base,
      // A file that changed while Scient was closed is taken in by the first look at it.
      mtimeMs: same ? state.mtimeMs : -1,
      size: state.size,
      savedEntries,
      savedPkg: document.pkg,
      firstEditAt: document.isSameSince(savedEntries) ? null : 0,
      editedAt: 0,
      merging: false,
      saveProblem: null,
      fileProblem: null,
      saveMs: null,
      note: journalNote.read(journal),
      earlier,
      retry: null,
      notAdded: [],
      keepNext: true,
      told: "",
    };
    follow(open);
    publish(open);
    documents.set(absolutePath, open);
    Deferred.doneUnsafe(firstDocument, Effect.void);
    return open;
  });

  const openFor = (address: OfficeAddress) => opening.withPermits(1)(load(address));

  // ── the file ─────────────────────────────────────────────────────────────────────────────

  const name = (open: OpenDocument, client: Client) =>
    (client.window = open.document.open("person", `person:${client.clientId}`));
  /** Everyone starts again, from the file as it is now. What they were writing they keep. */
  const replace = (open: OpenDocument, document: OfficeDocument, bytes: Uint8Array) => {
    open.document.destroy();
    open.document = document;
    open.documentId = NodeCrypto.randomUUID();
    open.savedEntries = 0;
    open.savedPkg = document.pkg;
    // This one was never tried, however many entries the one before had.
    open.retry = null;
    open.keepNext = true;
    open.firstEditAt = null;
    open.notAdded = [];
    open.news = [];
    open.unwritten = [];
    open.base = bytes;
    open.journalState = "unstarted";
    follow(open);
    for (const client of open.clients) {
      client.joining = {};
      client.at = null;
      client.panel = null;
      client.handle = null;
      name(open, client);
    }
    publish(open);
  };

  /** Its path can lead to another file by now, when a folder was moved or linked elsewhere. */
  const isThere = (open: OpenDocument) =>
    attempt(async () => {
      const path = NodePath.resolve(open.cwd, open.relativePath);
      if ((await NodeFSP.realpath(path)) !== open.absolutePath)
        throw new Error("It is another file.");
    }).pipe(
      Effect.mapError(() =>
        fail("The file is not there any more. The document is kept here.", "moved"),
      ),
    );
  /** Takes in a file changed outside. Nothing unsaved: read it anew. Otherwise merge. */
  const takeOutside = Effect.fn("OfficeStore.takeOutside")(function* (open: OpenDocument) {
    if (open.merging) return;
    yield* isThere(open);
    const state = yield* attempt(() => NodeFSP.stat(open.absolutePath), "unavailable");
    if (state.mtimeMs === open.mtimeMs && state.size === open.size) return;
    const bytes = new Uint8Array(
      yield* attempt(() => NodeFSP.readFile(open.absolutePath), "unavailable"),
    );
    const known = () => {
      open.base = bytes;
      open.mtimeMs = state.mtimeMs;
      open.size = state.size;
    };
    if (NodeBuffer.Buffer.from(bytes).equals(open.base)) return known();
    if (open.document.isSameSince(open.savedEntries)) {
      const document = yield* attempt(
        () => new open.engine.OfficeDocument(bytes, [], now),
        "unreadable",
      );
      // Someone may have gone on while it was read.
      if (open.document.isSameSince(open.savedEntries)) {
        replace(open, document, bytes);
        return known();
      }
      document.destroy();
    }
    open.merging = true;
    open.document
      .merge(open.base, bytes, ({ conflicts }) => {
        open.notAdded.push(...conflicts);
        // Their whole version stays in File versions, whatever the merge could not take.
        open.keepNext = true;
        open.retry = null;
        // What is here now is not what is in the file, even if nothing had to be changed.
        open.firstEditAt ??= now();
        open.merging = false;
        known();
      })
      .catch((cause: unknown) => {
        // It is read again: another program may still be writing it.
        open.merging = false;
        open.fileProblem = { message: describe(cause), code: "unreadable" };
        tellStatus(open);
      });
    publish(open);
  });

  const save = Effect.fn("OfficeStore.save")(function* (open: OpenDocument) {
    publish(open);
    if (open.document.isSameSince(open.savedEntries)) return;
    const startedAt = now();
    const saved = yield* attempt(() => open.document.save());
    if (saved.faults.length > 0) {
      open.retry = { entries: saved.entries, at: Infinity, delay: 0 };
      return yield* fail(
        `The file was left as it was, because what would be written differs from the document (${saved.faults[0]}).`,
        "check-failed",
      );
    }
    const journaled = open.unwritten.length === 0 && open.journalState === "good";
    if (journaled) yield* attempt(() => journalSaving(open.journal, saved.bytes, saved.entries));
    yield* isThere(open);
    yield* workspaceFileSystem
      .writeBinaryFile({
        cwd: open.cwd,
        relativePath: open.relativePath,
        bytes: saved.bytes,
        expectedRevision: bytesRevision(NodeBuffer.Buffer.from(open.base)),
        ...(open.keepNext ? { keepPreviousVersion: true as const } : {}),
      })
      .pipe(Effect.mapError((cause) => fail(describe(cause), writeProblem(cause))));
    open.saveMs = now() - startedAt;
    open.keepNext = false;
    open.base = saved.bytes;
    open.savedEntries = saved.entries;
    open.savedPkg = saved.pkg;
    // The next look reads it once more: someone else may have written it right after this.
    open.mtimeMs = -1;
    if (journaled) yield* attempt(() => journalSaved(open.journal, saved.bytes, saved.entries));
    else {
      // A journal that never started still needs its header and complete history.
      if (open.journalState !== "unstarted") open.journalState = "overtaken";
      yield* attempt(() => journalOvertaken(open.journal));
    }
  });

  const saveNow = (open: OpenDocument) => {
    const entries = open.document.entries;
    return save(open).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          open.retry = null;
          if (open.unwritten.length > 0 || open.journalState !== "good") return;
          open.saveProblem = null;
          if (open.note === "unreadable") return;
          open.note = null;
          journalNote.write(open.journal, null);
        }),
      ),
      Effect.catch((error) =>
        Effect.sync(() => {
          open.saveProblem = error;
          const last = open.retry?.entries === entries ? open.retry : null;
          if (last?.at === Infinity) return;
          const delay = last ? Math.min(last.delay * 2, 30_000) : SAVE_QUIET_MS;
          open.retry = { entries, at: now() + delay, delay };
        }),
      ),
      Effect.andThen(
        Effect.sync(() => {
          if (open.document.isSameSince(open.savedEntries)) open.firstEditAt = null;
          tellStatus(open);
        }),
      ),
    );
  };
  const tick = Effect.fn("OfficeStore.tick")(function* (open: OpenDocument, isAsked = false) {
    const problem = yield* takeOutside(open).pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(error)),
    );
    if (problem !== null || !open.merging) open.fileProblem = problem;
    tellStatus(open);
    const at = now();
    const due =
      open.firstEditAt !== null &&
      (isAsked ||
        ((open.retry?.entries !== open.document.entries || at >= open.retry.at) &&
          (at - open.editedAt >= SAVE_QUIET_MS || at - open.firstEditAt >= SAVE_LATEST_MS)));
    // Its file is a version this document does not have yet.
    if (due && !open.merging) yield* saveNow(open);
  });

  /** The line of every open editor. */
  const lines = new Map<
    string,
    { readonly open: OpenDocument; readonly client: Client; leftAt: number | null }
  >();
  /** Someone may have to get the turn sooner than the next look. */
  const wake = yield* Queue.sliding<void>(1);
  const forEachDocument = (
    work: (open: OpenDocument) => Effect.Effect<void, OfficeError>,
    rest: Effect.Effect<unknown> = Effect.sleep(TICK_MS),
  ) =>
    Effect.suspend(() =>
      Effect.forEach(
        [...documents.values()],
        (open) =>
          work(open).pipe(
            Effect.catchCause((cause) => Effect.logWarning("Office document check failed", cause)),
          ),
        { discard: true },
      ),
    ).pipe(
      Effect.andThen(rest),
      Effect.forever,
      (loop) => Effect.andThen(Deferred.await(firstDocument), loop),
      Effect.forkScoped,
    );
  // A file that takes long to write must not keep anyone from their turn.
  yield* forEachDocument(
    (open) =>
      Effect.sync(() => {
        open.document.tick();
        publish(open);
      }),
    Effect.suspend(() => {
      const at = now();
      for (const [clientId, { leftAt }] of lines)
        if (leftAt !== null && leftAt + LAST_LETTERS_MS < at) lines.delete(clientId);
      let next = at + TICK_MS;
      for (const { document } of documents.values()) next = Math.min(next, document.until);
      const left = Math.max(5, next - at);
      return Queue.take(wake).pipe(Effect.timeoutOption(left));
    }),
  );
  yield* forEachDocument((open) => open.lock.withPermits(1)(tick(open)));

  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      [...documents.values()],
      (open) =>
        open.lock
          .withPermits(1)(Effect.suspend(() => (open.merging ? Effect.void : saveNow(open))))
          .pipe(Effect.ignore),
      { discard: true },
    ),
  );

  // ── editors ──────────────────────────────────────────────────────────────────────────────

  const connect = (input: OfficeConnectInput): Stream.Stream<OfficeEvent, OfficeError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { clientId, documentId, have } = input;
        const open = yield* openFor(input);
        const queue = yield* Effect.acquireRelease(Queue.unbounded<OfficeEvent>(), (queue) =>
          Queue.shutdown(queue),
        );
        const client: Client = {
          clientId,
          queue,
          window: "",
          joining: { documentId, have },
          at: null,
          root: yield* attempt(() => NodeFSP.realpath(input.cwd)),
          panel: null,
          handle: null,
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            // Its old line can take a while to be noticed as gone.
            const old = lines.get(clientId);
            old?.open.clients.delete(old.client);
            lines.set(clientId, { open, client, leftAt: null });
            open.clients.add(client);
            name(open, client);
            publish(open);
          }),
          () =>
            Effect.sync(() => {
              const line = lines.get(clientId);
              if (line?.client !== client) return;
              line.leftAt = now();
              open.clients.delete(client);
              open.document.leave(client.window);
              publish(open);
              Queue.offerUnsafe(wake, undefined);
              tell(open, { _tag: "presence", window: client.window, at: null });
            }),
        );
        return Stream.fromQueue(queue);
      }),
    );

  /** Takes what an editor says, in the order it said it. Its answers come with the events. */
  const send = Effect.fn("OfficeStore.send")(function* (input: OfficeSendInput) {
    const line = lines.get(input.clientId);
    if (line === undefined) return yield* fail("This editor is not connected.");
    const { open, client } = line;
    // It hears of the document that took the place of this one, and keeps what it wrote.
    if (input.documentId !== open.documentId) return;
    // Giving back the turn can execute a waiting command synchronously. Invalidate its
    // selection first, even when the panel update comes in the very same message.
    if (input.panel !== undefined && line.leftAt === null) {
      client.handle = null;
      client.panel = input.panel;
    }
    if (input.said !== undefined)
      yield* attempt(() => {
        try {
          for (const said of input.said!)
            open.document.hear(client.window, JSON.parse(said) as Said);
        } finally {
          publish(open);
          Queue.offerUnsafe(wake, undefined);
        }
      });
    // The window hears of it by its status. What it says next must not wait for the disk.
    if (input.save === true)
      yield* open.lock.withPermits(1)(tick(open, true)).pipe(Effect.ignore, Effect.forkIn(scope));
    if (line.leftAt !== null || input.documentId !== open.documentId) return;
    if (input.at === undefined) return;
    client.at = input.at;
    tell(open, { _tag: "presence", window: client.window, at: input.at }, client);
  });

  // ── agents ───────────────────────────────────────────────────────────────────────────────

  const desks = new Map<string, AgentDesk>();
  /** By the file itself, as in `documents`, and at once, so that requests keep their order. */
  const deskOf = ({ cwd, path }: OfficeAddress, actor: OfficeActor, { AgentDesk }: WordEngine) => {
    const file = NodeFS.realpathSync.native(NodePath.resolve(cwd, path));
    const key = JSON.stringify([actor, file]);
    const desk = desks.get(key) ?? new AgentDesk(actor);
    desks.set(key, desk);
    return desk;
  };
  /** Commands whose result was once in the file as the agent hears it. */
  const written = new WeakSet<AgentDone>();
  const current = Effect.fn("OfficeStore.current")(function* (address: OfficeAddress) {
    const open = yield* openFor(address);
    yield* open.lock.withPermits(1)(takeOutside(open));
    return open;
  });
  const snapshot = Effect.fn("OfficeStore.snapshot")(function* (
    address: OfficeAddress,
    threadId?: string,
  ) {
    const open = yield* current(address);
    const pending = [...open.clients].some(
      ({ panel, joining }) =>
        joining === null && panel && panel.threadId === threadId && panel.pending,
    );
    const pkg = open.document.pkg;
    return {
      pkg,
      bytes: () => open.engine.wordSnapshotBytes(pkg),
      version: versionOf(open),
      status: statusOf(open),
      pending,
      cacheOwner: open.document as object,
    };
  });

  /** A live view belongs to one project and conversation, even if two projects
   * open the very same file. Closing a tab removes it before late edits drain. */
  const panels = (root: string, actor: OfficeActor) =>
    [...lines.values()].flatMap(({ client, open, leftAt }) => {
      const { panel } = client;
      return leftAt === null &&
        client.root === root &&
        client.joining === null &&
        panel &&
        actor === `agent:${panel.threadId}`
        ? [{ open, client, panel }]
        : [];
    });

  // Retain only routing information for lost replies, never the selection or the
  // client. The live panel owns the handle until the next report or disconnect.
  const selections = new Map<string, WordContextScope & OfficeAddress>();
  const bind = (client: Client, scope: WordContextScope, path: string) => {
    const known = client.handle && selections.get(client.handle);
    if (known && sameScope(known, scope)) return client.handle!;
    const handle = NodeCrypto.randomBytes(8).toString("hex");
    client.handle = handle;
    selections.set(handle, { ...scope, path });
    if (selections.size > 100) selections.delete(selections.keys().next().value!);
    return handle;
  };

  const context = Effect.fn("OfficeStore.context")(function* (
    scope: WordContextScope,
    path?: string,
  ) {
    const root = yield* attempt(() => NodeFSP.realpath(scope.cwd));
    return yield* attempt(() => {
      const active = panels(root, scope.actor);
      // A path filter must not hide an ambiguous target in a different document.
      const visible = active.filter(({ panel }) => panel.visible);
      return [...Map.groupBy(active, (entry) => entry.open)].flatMap(([open, clients]) => {
        const relative = NodePath.relative(root, open.absolutePath).split(NodePath.sep).join("/");
        if (
          relative.startsWith("../") ||
          NodePath.isAbsolute(relative) ||
          (path !== undefined && path !== relative)
        )
          return [];
        const version = versionOf(open);
        const paragraphs = clients.some(
          ({ panel }) => panel.visible && !panel.pending && panel.selection?.version === version,
        )
          ? open.document.read()
          : [];
        const editors = clients.map(({ client, panel }) =>
          open.engine.checkedPanel(
            panel,
            version,
            paragraphs,
            visible.length === 1 && !open.merging ? () => bind(client, scope, relative) : undefined,
          ),
        );
        return [{ path: relative, version, status: statusOf(open), editors }];
      });
    });
  });

  /** Asks for something. When the agent stops waiting before it is done, it is not done. */
  const asking = (
    address: OfficeAddress,
    actor: OfficeActor,
    ask: (desk: AgentDesk, word: WordEngine) => AgentCall,
  ) =>
    Effect.flatMap(engine, (word) =>
      Effect.acquireUseRelease(
        attempt(() => ask(deskOf(address, actor, word), word)),
        (call) => inTurn(address, call),
        (call) => Effect.sync(call.leave),
      ),
    );
  /** Does something in the document's own time. */
  const inTurn = Effect.fn("OfficeStore.inTurn")(function* (
    address: OfficeAddress,
    call: AgentCall,
  ) {
    const open = yield* current(address);
    const result = yield* attempt(() => {
      const done = call.run(open.document, open.documentId);
      publish(open);
      return done;
    });
    // An agent may go on with the file itself.
    yield* open.lock.withPermits(1)(tick(open, true));
    const { made, documentId, entries } = result;
    // One save can hold several commands, and then what the first one left was never in the file.
    const isWritten =
      documentId === open.documentId &&
      entries <= open.savedEntries &&
      open.engine.changedSince(made, open.savedPkg).length === 0;
    if (isWritten) written.add(result);
    return {
      result,
      version: versionOf(open),
      isRepeated: call.isRepeated || result.isRepeated === true,
      /** What is not as this command left it any more, with its text now. */
      superseded: open.engine.changedSince(made, open.document.pkg),
      status: { ...problemOf(open), saved: written.has(result) },
    };
  });

  /** `pick`: what of the document the agent gets. Only that counts as read. */
  const read = Effect.fn("OfficeStore.read")(function* <A extends ReadonlyArray<WordParagraph>>(
    address: OfficeAddress,
    actor: OfficeActor,
    pick: (paragraphs: ReadonlyArray<WordParagraph>) => A,
  ) {
    const open = yield* current(address);
    return yield* attempt(() => {
      const all = open.document.read();
      const picked = pick(all);
      deskOf(address, actor, open.engine).read(picked, all);
      return {
        paragraphs: picked,
        version: versionOf(open),
        status: statusOf(open),
        notAdded: open.notAdded,
      };
    });
  });
  const edit = (
    address: OfficeAddress,
    actor: OfficeActor,
    edits: ReadonlyArray<OfficeAgentEdit>,
    options: OfficeAgentEditOptions,
  ) => asking(address, actor, (desk) => desk.edit(edits, options));
  const replaceSelection = Effect.fn("OfficeStore.replaceSelection")(function* (
    scope: WordContextScope,
    handle: string,
    replacement: string,
    path?: string,
  ) {
    const address = selections.get(handle);
    const stale = "This request made no new edit. The Word selection is unavailable or changed.";
    if (!address || !sameScope(address, scope)) return yield* fail(stale, "selection");
    // A supplied path is only an assertion about the handle, including on retries.
    // Never normalize it or use it to look up a file or an earlier receipt.
    if (path !== undefined && path !== address.path)
      return yield* fail(
        "This request made no new edit. The path differs from the selected document.",
        "selection",
      );
    const { cwd, actor } = scope;
    const root = yield* attempt(() => NodeFSP.realpath(cwd));
    const done = yield* asking(address, actor, (desk, { EditRefused }) =>
      desk.replaceSelection(handle, replacement, (document) => {
        const [active, other] = panels(root, actor).filter(({ panel }) => panel.visible);
        if (
          !active ||
          other ||
          active.open.document !== document ||
          active.client.handle !== handle ||
          active.open.merging ||
          active.panel.pending ||
          active.panel.waitingDrafts ||
          active.panel.selection?.version !== versionOf(active.open)
        )
          throw new EditRefused("selection", stale);
        return active.panel.selection;
      }),
    );
    return { ...done, path: address.path };
  });
  /** `edit`: the name of the edit to take back. */
  const undo = (address: OfficeAddress, actor: OfficeActor, edit: string) =>
    asking(address, actor, (desk) => desk.undo(edit));

  return { connect, send, read, edit, replaceSelection, undo, snapshot, context };
});

export class OfficeStore extends Context.Service<
  OfficeStore,
  Effect.Success<typeof makeOfficeStore>
>()("t3/scient/office/OfficeStore") {}

export const layer = Layer.effect(OfficeStore, makeOfficeStore).pipe(
  Layer.provide(ProcessRunner.layer),
);
