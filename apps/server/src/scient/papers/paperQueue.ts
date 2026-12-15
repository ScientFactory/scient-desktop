// @effect-diagnostics nodeBuiltinImport:off
import { nestedStorage, scientProjectRootFor } from "@scientfactory/scient-sources/project-files";
import * as NodeCrypto from "node:crypto";

import {
  AccountsError,
  EnvironmentId,
  PaperItem,
  PaperVersion,
  ProjectId,
  ThreadId,
  type AccountId,
  type PaperAsked,
  type PaperQueueSummary,
  type PaperQueueContinueInput,
  type PreviewTabId,
  type PaperRequest,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../../config.ts";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { AccountsService } from "../accounts/AccountsService.ts";
import { userRunInvocation } from "../accounts/checkAccounts.ts";
import type { ScientSourceAttachmentRetrieval } from "@scientfactory/scient-sources";
import { pinScientLibrarySource } from "@scientfactory/scient-sources/project-pins";
import { attachSourcePdf } from "../sources/ScientSourcesCoordinator.ts";
import { addPaperToLibrary, type PaperIntakeResult } from "../sources/paperIntake.ts";
import {
  resolveLibrarySourceId,
  syncProjectBibliography,
} from "../sources/LibraryProjectSources.ts";
import { resolveScientLibraryStoreAt } from "../sources/SourcesBackend.ts";
import { keyedIdentifierLookup } from "../sources/researchKeys.ts";
import { makeSourceImportAnalytics } from "../../telemetry/SourceImportAnalytics.ts";
import {
  PAPERS_THREAD,
  fetchOnePaper,
  pausedPublishers,
  releaseHolds,
  type PaperRequester,
} from "./paperAttempt.ts";
import { ownsPublisherTab, publisherProgress, forgetPublisherTab } from "./paperFetch.ts";
import { paperFileName, type Paper } from "./paperLookup.ts";
import { pdfNamesPaper, readPdfFacts } from "./pdfCheck.ts";

export type { PaperRequester } from "./paperAttempt.ts";

const QUEUE_FILE = [".scient", "papers", "queue.json"] as const;
type Need = NonNullable<PaperItem["needed"]>;
type Publisher = NonNullable<PaperQueueContinueInput["publisher"]>;
/** The projects with unfinished papers, in the server's state, so a restart finds them. */
const UNFINISHED_FILE = ["papers", "unfinished.json"] as const;
const BROWSER_RETRY_GAP = "1 minute";
const MOST_BROWSER_FAILURES = 5;

const StoredRequester = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: Schema.optionalKey(ThreadId),
  projectId: Schema.optionalKey(ProjectId),
  scheduledTaskId: Schema.optionalKey(Schema.String),
  browser: Schema.Boolean,
});
/** A PDF the queue saved: which paper it is and which version, for the next request. */
const SavedFile = Schema.Struct({
  doi: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  version: PaperVersion,
  /** Its bytes when saved: a file replaced since is not that copy any more. */
  sha256: Schema.String,
});
type SavedFile = typeof SavedFile.Type;
const Stored = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  items: Schema.Array(PaperItem),
  /** Who asked for each paper, so a restart keeps it to what they may use. */
  requesters: Schema.optional(Schema.Record(Schema.String, StoredRequester)),
  /** Who asked to file a paper someone else had asked for, so the Library credits them. */
  filers: Schema.optional(Schema.Record(Schema.String, StoredRequester)),
  /** Each PDF it saved, by its path in the project. */
  files: Schema.optional(Schema.Record(Schema.String, SavedFile)),
});
const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(Stored));
const encodeStored = Schema.encodeSync(Schema.fromJsonString(Stored));

interface Queue {
  readonly root: string;
  threadId: ThreadId | undefined;
  items: Map<string, PaperItem>;
  running: boolean;
  readonly signals: Map<string, Set<string>>;
  readonly watching: Set<PreviewTabId>;
  /** Counts the user's actions, so an attempt that began before one doesn't undo it. */
  acted: number;
  /** Whoever last acted here: the environment the queue runs in. */
  requester: PaperRequester;
  /** Each paper runs with what its requester may use, whoever else asked since. */
  readonly requesters: Map<string, PaperRequester>;
  /** Who added the Library request to a paper someone else asked for. */
  readonly filers: Map<string, PaperRequester>;
  readonly files: Map<string, SavedFile>;
  browserDown: boolean;
  readonly browserFailures: Map<string, number>;
  /** One write of queue.json at a time. */
  readonly writes: Semaphore.Semaphore;
}
const queues = new Map<string, Queue>();

const savePdf = Effect.fn("Papers.save")(
  function* (root: string, paper: Paper, bytes: Uint8Array) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = path.join(root, "papers");
    yield* fs.makeDirectory(folder, { recursive: true });
    const name = paperFileName(paper);
    for (let copy = 1; ; copy += 1) {
      const file = copy === 1 ? name : name.replace(/\.pdf$/u, `-${copy}.pdf`);
      const target = path.join(folder, file);
      // Exclusive, so two saves of different papers can't take the same name.
      const created = yield* fs.writeFile(target, bytes, { flag: "wx" }).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
      );
      if (created) return `papers/${file}`;
      // The same paper again reuses its file.
      if (Buffer.from(yield* fs.readFile(target)).equals(Buffer.from(bytes)))
        return `papers/${file}`;
    }
  },
  Effect.mapError(
    () => new AccountsError({ reason: "unavailable", message: "The PDF could not be saved." }),
  ),
);

const unfinished = (queue: Queue) =>
  [...queue.items.values()].some((item) => item.state === "waiting" || item.state === "needs-you");

const unfinishedLock = Semaphore.makeUnsafe(1);

const unfinishedFile = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig);
  const path = yield* Path.Path;
  return Option.map(config, ({ stateDir }) => path.join(stateDir, ...UNFINISHED_FILE));
});

/** The projects whose papers were unfinished when last stored, read from the server's state. */
const unfinishedRoots = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* unfinishedFile;
  if (Option.isNone(file)) return [];
  const text = yield* fs.readFileString(file.value).pipe(Effect.orElseSucceed(() => "[]"));
  return Option.getOrElse(decodeRoots(text), () => []);
});
const decodeRoots = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeRoots = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const noteUnfinished = Effect.fn("Papers.queue.noteUnfinished")(function* (queue: Queue) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* unfinishedFile;
  if (Option.isNone(file)) return;
  const roots = new Set(yield* unfinishedRoots);
  const listed = roots.has(queue.root);
  if (listed === unfinished(queue)) return;
  if (listed) roots.delete(queue.root);
  else roots.add(queue.root);
  yield* fs.makeDirectory(path.dirname(file.value), { recursive: true });
  yield* writeReplacing(file.value, encodeRoots([...roots]));
}, unfinishedLock.withPermits(1));

/** Written beside the old file and moved over it, so a crash leaves one or the other whole. */
const writeReplacing = Effect.fn("Papers.queue.writeReplacing")(function* (
  file: string,
  text: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const temporary = `${file}.${NodeCrypto.randomUUID()}.tmp`;
  yield* fs.writeFileString(temporary, text);
  yield* fs
    .rename(temporary, file)
    .pipe(Effect.onError(() => fs.remove(temporary).pipe(Effect.ignore)));
});

/** The queue survives a restart in the project, next to its sources. */
const store = Effect.fn("Papers.queue.store")(function* (queue: Queue) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(queue.root, ...QUEUE_FILE);
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* writeReplacing(
    file,
    encodeStored({
      ...(queue.threadId === undefined ? {} : { threadId: queue.threadId }),
      items: [...queue.items.values()],
      requesters: Object.fromEntries(
        [...queue.requesters].filter(([itemId]) => queue.items.has(itemId)),
      ),
      filers: Object.fromEntries([...queue.filers].filter(([itemId]) => queue.items.has(itemId))),
      files: Object.fromEntries(queue.files),
    }),
  ).pipe(queue.writes.withPermits(1));
});

const unreadable = () =>
  new AccountsError({ reason: "unavailable", message: "This project's paper list can't be read." });

/** The stored queue, none when there is no file; a file that can't be read is never replaced. */
const readStored = Effect.fn("Papers.queue.read")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(root, ...QUEUE_FILE);
  const text = yield* fs.readFileString(file).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(Option.none<string>()),
    ),
    Effect.mapError(unreadable),
  );
  if (Option.isNone(text)) return Option.none();
  const stored = decodeStored(text.value);
  // Kept aside rather than overwritten, so the papers it listed can still be read.
  if (Option.isNone(stored)) {
    yield* fs.rename(file, `${file}.unreadable`).pipe(Effect.mapError(unreadable));
    yield* Effect.logWarning("A project's paper queue could not be read; it was set aside.", {
      file,
    });
  }
  return stored;
});

const load = Effect.fn("Papers.queue.load")(function* (root: string, requester: PaperRequester) {
  const known = queues.get(root);
  if (known) return known;
  const stored = Option.getOrUndefined(yield* readStored(root));
  const queue: Queue = {
    root,
    threadId: stored?.threadId,
    items: new Map((stored?.items ?? []).map((item) => [item.itemId, item])),
    running: false,
    signals: new Map(),
    watching: new Set(),
    acted: 0,
    requester,
    requesters: new Map(Object.entries(stored?.requesters ?? {})),
    filers: new Map(Object.entries(stored?.filers ?? {})),
    files: new Map(Object.entries(stored?.files ?? {})),
    browserDown: false,
    browserFailures: new Map(),
    writes: Semaphore.makeUnsafe(1),
  };
  queues.set(root, queue);
  return queue;
});

/** A paper no route reached that the person hasn't put away. */
const isUnreached = (item: PaperItem) =>
  (item.state === "no-access" || item.state === "not-found") && item.dismissed !== true;

const livePublisherTab = (need: Need, environmentId: EnvironmentId) =>
  need.tabId &&
  need.profileId &&
  (need.kind === "check" || need.kind === "terms") &&
  ownsPublisherTab(need.tabId, environmentId, need.profileId, need.kind, need.openUrl)
    ? need.tabId
    : undefined;

/** Group expired checks under a live check for that publisher and profile. Keep stored
 * routes and requesters intact. Terms and separate live tabs have their own decisions. */
const activityItems = (queue: Queue): PaperItem[] => {
  const items = [...queue.items.values()];
  const checks = new Map<string, Need>();
  const gate = (need: Need) => JSON.stringify([need.site, need.profileId]);
  const live = (need: Need) => livePublisherTab(need, queue.requester.environmentId);
  for (const { state, needed } of items) {
    if (state === "needs-you" && needed?.kind === "check" && live(needed))
      checks.set(gate(needed), needed);
  }
  return items.map((item) => {
    const need = item.needed;
    if (item.state !== "needs-you" || !need || live(need)) return item;
    const replacement = need.kind === "check" && checks.get(gate(need));
    if (replacement) return { ...item, needed: replacement };
    if (!need.tabId) return item;
    const { tabId: _expired, ...needed } = need;
    return { ...item, needed };
  });
};

const summary = (queue: Queue, now: number): PaperQueueSummary => {
  const items = activityItems(queue);
  const requests = new Map<string, PaperRequest>();
  for (const { needed, state } of items) {
    if (state !== "needs-you" || !needed) continue;
    const key = JSON.stringify([
      needed.kind,
      needed.accountId,
      needed.site,
      needed.profileId,
      needed.tabId,
    ]);
    requests.set(key, {
      ...needed,
      count: (requests.get(key)?.count ?? 0) + 1,
    });
  }
  const through = items.findLast((item) => item.state === "saved")?.through;
  return {
    root: queue.root,
    ...(queue.threadId === undefined ? {} : { threadId: queue.threadId }),
    ...(through ? { through } : {}),
    waiting: items.filter((item) => item.state === "waiting").length,
    saved: items.filter((item) => item.state === "saved").length,
    failed: items.filter(isUnreached).length,
    requests: [...requests.values()],
    paused: pausedPublishers(now).map(({ site, until }) => ({
      site,
      until: DateTime.formatIso(DateTime.makeUnsafe(until)),
    })),
  };
};

const announce = Effect.fn("Papers.queue.announce")(function* (queue: Queue) {
  const accounts = yield* AccountsService;
  yield* store(queue).pipe(
    Effect.andThen(noteUnfinished(queue)),
    Effect.catchCause((cause) =>
      Effect.logWarning("A project's paper queue could not be stored.", { cause }),
    ),
  );
  yield* accounts.setPaperQueue(summary(queue, yield* Clock.currentTimeMillis));
});

/** An agent's request carries its conversation; the user's own does not. */
const actorOf = (requester: PaperRequester) =>
  requester.threadId === undefined ? ("user" as const) : ("agent" as const);

const attach = Effect.fn("Papers.attach")(function* (
  root: string,
  source: NonNullable<PaperAsked["source"]>,
  relative: string,
  retrieval: ScientSourceAttachmentRetrieval | undefined,
  requester: PaperRequester,
) {
  const path = yield* Path.Path;
  // A request to file a paper was allowed to change the Library when it was made.
  const library = yield* resolveScientLibraryStoreAt(root, "write", "until-done").pipe(
    Effect.mapError(
      () =>
        new AccountsError({
          reason: "unavailable",
          message: `The PDF is in ${relative}, but it could not be attached to this source.`,
        }),
    ),
  );
  return yield* Effect.tryPromise({
    try: async () =>
      attachSourcePdf({
        root: library?.store ?? root,
        sourceId: library
          ? ((await resolveLibrarySourceId(library, source.sourceId)) ?? source.sourceId)
          : source.sourceId,
        expectedRevision: source.expectedRevision,
        pdfPath: path.join(root, relative),
        fileName: path.basename(relative),
        actor: actorOf(requester),
        ...(retrieval ? { retrieval } : {}),
      }),
    catch: () =>
      new AccountsError({
        reason: "unavailable",
        message: `The PDF is in ${relative}, but it could not be attached to this source.`,
      }),
  });
});

const intoLibrary = Effect.fn("Papers.intoLibrary")(function* (
  root: string,
  paper: Paper,
  relative: string,
  retrieval: ScientSourceAttachmentRetrieval | undefined,
  requester: PaperRequester,
  libraryId?: string,
) {
  const resolveIdentifier = yield* keyedIdentifierLookup();
  const observer = yield* makeSourceImportAnalytics(actorOf(requester));
  const failed: PaperIntakeResult = {
    outcome: "not-added",
    message: "The Library could not be updated.",
  };
  // A request to add a paper was allowed to change the Library when it was made.
  const library = yield* resolveScientLibraryStoreAt(root, "write", "until-done").pipe(
    Effect.mapError(() => failed),
  );
  return yield* Effect.tryPromise({
    try: async () => {
      if (libraryId && !library) return failed;
      const target = libraryId
        ? (await scientProjectRootFor(nestedStorage(root, libraryId))).root
        : root;
      const added = await addPaperToLibrary(
        {
          root,
          ...(library ? { store: library.store } : {}),
          pdfRelativePath: relative,
          ...(paper.doi ? { doi: paper.doi } : {}),
          ...(paper.arxiv ? { arxiv: paper.arxiv } : {}),
          actor: actorOf(requester),
          resolveIdentifier,
          fallback: {
            ...(paper.title ? { title: paper.title } : {}),
            ...(paper.year ? { year: paper.year } : {}),
            ...(paper.pageRange ? { pageRange: paper.pageRange } : {}),
          },
          ...(retrieval ? { retrieval } : {}),
        },
        observer,
      );
      // A paper added from a project is pinned there, as any other intake is. The source is in
      // the Library either way, so a pin that fails does not undo the add.
      if (library && added.outcome !== "not-added") {
        try {
          const result = await pinScientLibrarySource({
            projectRoot: target,
            library: library.library,
            sourceId: added.sourceId,
            actor: actorOf(requester),
          });
          if (result.outcome === "not-found") throw new Error("Missing paper");
        } catch {
          return {
            ...added,
            filingWarning:
              "Saved in the Library. Check the selected library before trying to file this paper again.",
          };
        }
        try {
          await syncProjectBibliography({ ...library, root: target }, actorOf(requester));
        } catch {
          return {
            ...added,
            filingWarning: "Paper filed. The bibliography could not be updated. Sync it again.",
          };
        }
      }
      return added;
    },
    catch: () => failed,
  }).pipe(Effect.catch(Effect.succeed));
});

const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

/** Whether a file the queue saved is still the bytes it saved. */
const intact = Effect.fn("Papers.queue.intact")(function* (queue: Queue, relative: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const recorded = queue.files.get(relative);
  const bytes = yield* fs.readFile(path.join(queue.root, relative)).pipe(Effect.option);
  return recorded !== undefined && Option.isSome(bytes) && sha256(bytes.value) === recorded.sha256;
});

/** The copy of this paper the queue saved before, or one already in papers/ that names it. */
const savedBefore = Effect.fn("Papers.queue.savedBefore")(function* (queue: Queue, paper: Paper) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const present = (relative: string) =>
    fs.exists(path.join(queue.root, relative)).pipe(Effect.orElseSucceed(() => false));
  const bytesOf = (relative: string) =>
    fs.readFile(path.join(queue.root, relative)).pipe(Effect.option);
  const doi = paper.doi?.toLowerCase();
  for (const [relative, file] of queue.files) {
    const same =
      (doi !== undefined && file.doi?.toLowerCase() === doi) ||
      (doi === undefined && file.url !== undefined && file.url === paper.landingUrl);
    const bytes = same ? yield* bytesOf(relative) : Option.none();
    if (Option.isSome(bytes) && sha256(bytes.value) === file.sha256)
      return { path: relative, version: file.version };
  }
  // A file the queue didn't record is this paper only if its own text names it.
  const relative = `papers/${paperFileName(paper)}`;
  if (queue.files.has(relative) || !(yield* present(relative))) return undefined;
  const bytes = yield* bytesOf(relative);
  if (Option.isNone(bytes)) return undefined;
  const facts = yield* readPdfFacts(bytes.value);
  return facts && pdfNamesPaper(paper, facts)
    ? { path: relative, version: "unknown" as const }
    : undefined;
});

const runItem = Effect.fn("Papers.queue.item")(function* (queue: Queue, item: PaperItem) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const acted = queue.acted;
  const signals = new Set<string>();
  queue.signals.set(item.itemId, signals);
  // A paper from an older queue file has no record of who asked, so it gets free copies only.
  const requester: PaperRequester = queue.requesters.get(item.itemId) ?? {
    environmentId: queue.requester.environmentId,
    browser: false,
  };
  const fetched = yield* fetchOnePaper(item, requester, (paper) =>
    savedBefore(queue, paper).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    ),
  ).pipe(
    Effect.catch((error) =>
      Effect.succeed({ state: "no-access" as const, message: error.message, broken: true }),
    ),
  );
  // The browser going away says nothing about the paper, so it waits for the browser instead.
  queue.signals.delete(item.itemId);
  const failures = (queue.browserFailures.get(item.itemId) ?? 0) + 1;
  if ("broken" in fetched && failures < MOST_BROWSER_FAILURES) {
    queue.browserFailures.set(item.itemId, failures);
    queue.browserDown = true;
    return;
  }
  // Another request may have asked meanwhile to file this paper.
  const { itemId, doi, url, source, library, libraryId } = queue.items.get(item.itemId) ?? item;
  const filer = queue.filers.get(itemId) ?? requester;
  const base = {
    itemId,
    ...(doi ? { doi } : {}),
    ...(url ? { url } : {}),
    ...(source ? { source } : {}),
    ...(library ? { library } : {}),
    ...(libraryId ? { libraryId } : {}),
    title: ("paper" in fetched ? fetched.paper?.title : undefined) ?? item.title,
  };
  const known = base.title === undefined ? (({ title: _, ...rest }) => rest)(base) : base;
  const result = yield* Effect.gen(function* () {
    if (fetched.state !== "saved")
      return fetched.state === "needs-you"
        ? ({
            ...known,
            state: "needs-you",
            message: fetched.message,
            needed: fetched.needed,
          } as const)
        : ({ ...known, state: fetched.state, message: fetched.message } as const);
    const saved = fetched.path ?? (yield* savePdf(queue.root, fetched.paper, fetched.bytes!));
    const { version } = fetched;
    const savedBytes = fetched.bytes ?? (yield* fs.readFile(path.join(queue.root, saved)));
    queue.files.set(saved, {
      ...(fetched.paper.doi ? { doi: fetched.paper.doi } : {}),
      url: fetched.paper.landingUrl,
      version,
      sha256: sha256(savedBytes),
    });
    const retrieval =
      fetched.route === "saved-before" ? undefined : { route: fetched.route, version };
    const attached = source
      ? yield* attach(queue.root, source, saved, retrieval, filer)
      : undefined;
    const added =
      !source && library
        ? yield* intoLibrary(queue.root, fetched.paper, saved, retrieval, filer, libraryId)
        : undefined;
    const sourceId =
      attached && attached.outcome !== "stale"
        ? attached.record.sourceId
        : added && added.outcome !== "not-added"
          ? added.sourceId
          : undefined;
    const message =
      attached?.outcome === "stale"
        ? `This source changed meanwhile; attach ${saved} from there.`
        : added?.outcome === "not-added"
          ? `The PDF is in ${saved}, but it is not in the Library. ${added.message}`
          : added && "filingWarning" in added && typeof added.filingWarning === "string"
            ? added.filingWarning
            : undefined;
    return {
      ...known,
      state: "saved",
      route: fetched.route,
      published: fetched.published,
      version,
      path: saved,
      ...("through" in fetched && fetched.through ? { through: fetched.through } : {}),
      ...(sourceId ? { sourceId } : {}),
      ...(message ? { message } : {}),
    } as const;
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({ ...known, state: "no-access", message: error.message } as const),
    ),
  );
  // A request to file it that came while it was being filed runs it again, from the saved copy.
  const latest = queue.items.get(itemId);
  const refiled =
    result.state === "saved" &&
    latest !== undefined &&
    (latest.source?.sourceId !== source?.sourceId || (latest.library && !library));
  if (refiled) {
    queue.items.set(itemId, { ...latest, state: "waiting" });
    yield* announce(queue);
    return;
  }
  // The user acted while this attempt ran: what it asked them for may already be done.
  if (
    result.state === "needs-you" &&
    (queue.acted !== acted || signals.has("claimed") || signals.has(needKey(result.needed)))
  ) {
    releaseHolds([result.needed]);
    queue.items.set(itemId, {
      ...known,
      state: "waiting",
      ...(result.needed.kind === "terms" ? { needed: result.needed } : {}),
    });
    yield* announce(queue);
    return;
  }
  // A saved paper runs no more. Any other runs again, a Retry of an unreached one included, as
  // its requester and for its filer; what they may use is decided again when it runs.
  if (result.state === "saved") {
    queue.requesters.delete(itemId);
    queue.filers.delete(itemId);
  }
  queue.items.set(itemId, result);
  yield* announce(queue);
});

const needKey = (need: Need) =>
  JSON.stringify([
    need.kind,
    need.accountId,
    need.kind === "check" || need.kind === "terms"
      ? [need.site, need.profileId, need.tabId]
      : need.kind === "sign-in"
        ? need.profileId
        : undefined,
  ]);

/** Runs until nothing is waiting: publishers side by side, each one at a reader's pace. */
const work = Effect.fn("Papers.queue.work")(function* (queue: Queue) {
  while (true) {
    if (queue.browserDown) {
      queue.browserDown = false;
      yield* Effect.sleep(BROWSER_RETRY_GAP);
    }
    const waiting = [...queue.items.values()].filter((item) => item.state === "waiting");
    if (waiting.length > 0) {
      yield* Effect.forEach(waiting, (item) => runItem(queue, item), {
        concurrency: "unbounded",
        discard: true,
      });
      continue;
    }
    break;
  }
  queue.running = false;
});

const ensureRunning = Effect.fn("Papers.queue.run")(function* (queue: Queue) {
  if (queue.running) return;
  queue.running = true;
  yield* work(queue).pipe(
    Effect.provideService(
      AgentInvocationContext,
      userRunInvocation(PAPERS_THREAD, queue.requester.environmentId),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        queue.running = false;
      }),
    ),
    Effect.forkDetach,
  );
});

const sameAsked = (a: PaperAsked, b: PaperAsked) =>
  a.libraryId === b.libraryId &&
  ((a.doi !== undefined && a.doi.toLowerCase() === b.doi?.toLowerCase()) ||
    (a.doi === undefined && b.doi === undefined && a.url !== undefined && a.url === b.url));

/** Adds papers to the project's queue and returns them; a paper already queued is not repeated. */
export const requestPapers = Effect.fn("Papers.queue.request")(function* (
  root: string,
  papers: ReadonlyArray<PaperAsked>,
  requester: PaperRequester,
) {
  const queue = yield* load(root, requester);
  queue.requester = requester;
  if (requester.threadId !== undefined) queue.threadId = requester.threadId;
  const unfinished = [...queue.items.values()].some(
    (item) => item.state === "waiting" || item.state === "needs-you",
  );
  // A finished list has been read by whoever asked; a new list starts afresh. One paper joins it,
  // so a Get PDF doesn't wipe a list an agent hasn't read yet.
  if (!unfinished && papers.length > 1) {
    queue.items.clear();
    queue.requesters.clear();
    queue.filers.clear();
  }
  // A saved paper whose file was replaced or removed since is fetched again.
  const gone = new Set<string>();
  for (const item of queue.items.values())
    if (
      item.state === "saved" &&
      item.path !== undefined &&
      papers.some((asked) => sameAsked(item, asked)) &&
      !(yield* intact(queue, item.path))
    )
      gone.add(item.itemId);
  const items = papers.map((asked) => {
    const filed = (item: PaperItem) =>
      asked.source
        ? item.sourceId === asked.source.sourceId
        : !asked.library || item.sourceId !== undefined;
    const existing = [...queue.items.values()].find(
      (item) =>
        sameAsked(item, asked) &&
        !gone.has(item.itemId) &&
        item.state !== "no-access" &&
        item.state !== "not-found" &&
        // A saved paper not yet where this request files it goes again, to file its saved copy.
        (item.state !== "saved" || filed(item)) &&
        // One paper goes on one named source; another source asks for it again.
        !(asked.source && item.source && item.source.sourceId !== asked.source.sourceId),
    );
    const addsSource = existing?.source === undefined ? asked.source : undefined;
    const addsLibrary = asked.library === true && !existing?.library;
    if (existing) {
      const joins = existing.state !== "saved" && (addsSource || addsLibrary);
      // A second Get PDF rejoins the original check, including a new request to file its PDF.
      const retries =
        existing.state === "needs-you" &&
        !(existing.needed && livePublisherTab(existing.needed, requester.environmentId));
      const before = queue.requesters.get(existing.itemId);
      // The user's own request for an agent's unfinished paper makes it theirs; one already
      // underway goes again as theirs if it comes back waiting on them.
      const claims =
        requester.threadId === undefined &&
        existing.state !== "saved" &&
        before?.threadId !== undefined;
      if (claims) {
        queue.requesters.set(existing.itemId, requester);
        queue.signals.get(existing.itemId)?.add("claimed");
      }
      if (!joins && !retries) return existing;
      const { needed: _, message: __, ...unanswered } = existing;
      const joined: PaperItem = {
        ...(retries ? { ...unanswered, state: "waiting" as const } : existing),
        ...(existing.needed?.kind === "terms" ? { needed: existing.needed } : {}),
        ...(addsSource ? { source: addsSource } : {}),
        ...(addsLibrary ? { library: true } : {}),
      };
      queue.items.set(existing.itemId, joined);
      // A named source outranks the Library, so a redundant Library request keeps its filer.
      if (joins && (addsSource || existing.source === undefined))
        queue.filers.set(existing.itemId, requester);
      // It runs as whoever asked last; the user's own request stays theirs.
      if (retries && !claims && (before === undefined || before.threadId !== undefined))
        queue.requesters.set(existing.itemId, requester);
      return joined;
    }
    const item: PaperItem = { ...asked, itemId: NodeCrypto.randomUUID(), state: "waiting" };
    queue.items.set(item.itemId, item);
    queue.requesters.set(item.itemId, requester);
    return item;
  });
  yield* announce(queue);
  yield* ensureRunning(queue);
  return items;
});

/** A completed step wakes only the requests that actually depended on it. */
const release = Effect.fn("Papers.queue.release")(function* (
  queue: Queue,
  keys: ReadonlySet<string>,
  retryUnreached = false,
) {
  for (const signals of queue.signals.values()) for (const key of keys) signals.add(key);
  let changed = retryUnreached;
  for (const item of queue.items.values()) {
    if (item.state !== "needs-you" || !item.needed || !keys.has(needKey(item.needed))) continue;
    const { message: _, needed, ...rest } = item;
    releaseHolds([needed]);
    const publisher = needed.kind === "check" || needed.kind === "terms";
    const { tabId: _old, ...route } = needed;
    queue.items.set(item.itemId, {
      ...rest,
      state: "waiting",
      ...(publisher ? { needed: route } : {}),
    });
    changed = true;
  }
  if (!changed) return;
  yield* announce(queue);
  yield* ensureRunning(queue);
});

const matchesPublisher = (need: Need | undefined, target: Publisher) =>
  need?.kind === target.kind &&
  need.site === target.site &&
  need.profileId === target.profileId &&
  (target.tabId === undefined || need.tabId === target.tabId);

const watchPublisher = Effect.fn("Papers.queue.watchPublisher")(function* (
  queue: Queue,
  target: Publisher,
  legacyTerms = false,
) {
  const environmentId = queue.requester.environmentId;
  const owned = (need: Need) => livePublisherTab(need, environmentId);
  const matching = [...queue.items.values()].filter(
    (item) => item.state === "needs-you" && matchesPublisher(item.needed, target),
  );
  const item =
    target.tabId || legacyTerms
      ? matching[0]
      : (matching.find((row) => row.needed && !owned(row.needed)) ?? matching[0]);
  if (!item?.needed) return;
  const scope = userRunInvocation(PAPERS_THREAD, environmentId);
  let need = item.needed;
  if (!owned(need)) {
    // After a restart rebuild this route once and return its new tab to the original press.
    const stale = matching.flatMap((row) =>
      row.needed && !owned(row.needed) ? [needKey(row.needed)] : [],
    );
    yield* release(queue, new Set(stale));
    const replacement = yield* waitForPaper(queue.root, item.itemId, "150 seconds");
    if (
      replacement?.state !== "needs-you" ||
      !replacement.needed ||
      !matchesPublisher(replacement.needed, {
        kind: target.kind,
        site: target.site,
        profileId: target.profileId,
      }) ||
      !owned(replacement.needed)
    )
      return;
    need = replacement.needed;
  }
  const tabId = need.tabId;
  if (!tabId) return;
  const completed = needKey(need);
  if (legacyTerms) {
    const broker = yield* PreviewAutomationBroker;
    yield* broker
      .invoke({
        scope,
        tabId,
        updateCurrentTab: false,
        operation: "open",
        input: { tabId, reuseExistingTab: true, open: true },
      })
      .pipe(Effect.ignore);
  }
  if (queue.watching.has(tabId)) return tabId;
  queue.watching.add(tabId);
  yield* Effect.gen(function* () {
    const until = (yield* Clock.currentTimeMillis) + 30 * 60_000;
    while ((yield* Clock.currentTimeMillis) < until) {
      const progress = yield* publisherProgress(scope, tabId, target.site);
      if (progress === "gone") {
        forgetPublisherTab(tabId);
        yield* announce(queue);
        return;
      }
      if (progress === "ready") {
        if (!ownsPublisherTab(tabId, environmentId, target.profileId, target.kind, need.openUrl))
          return;
        forgetPublisherTab(tabId);
        const broker = yield* PreviewAutomationBroker;
        yield* broker
          .invoke({ scope, tabId, operation: "close", input: {}, updateCurrentTab: false })
          .pipe(Effect.ignore);
        for (const other of queues.values()) {
          if (other.requester.environmentId !== environmentId) continue;
          const keys = new Set([completed]);
          if (target.kind === "check") {
            for (const { state, needed } of other.items.values()) {
              if (
                state === "needs-you" &&
                needed?.kind === "check" &&
                needed.site === target.site &&
                needed.profileId === target.profileId &&
                !owned(needed)
              )
                keys.add(needKey(needed));
            }
          }
          yield* release(other, keys);
        }
        return;
      }
      if (
        ![...queue.items.values()].some(
          (item) => item.state === "needs-you" && item.needed?.tabId === tabId,
        )
      )
        return;
      yield* Effect.sleep("5 seconds");
    }
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        queue.watching.delete(tabId);
      }),
    ),
    Effect.forkDetach,
  );
  return tabId;
});

export const continuePapers = Effect.fn("Papers.queue.continue")(function* (
  root: string,
  requester: PaperRequester,
  options: Omit<PaperQueueContinueInput, "root"> & {
    signedIn?: ReadonlyArray<{ accountId: AccountId; profileId: string }>;
    connectedUniversity?: boolean;
  } = {},
) {
  const { signedIn, terms, unreached, publisher, allowedAccount, connectedUniversity } = options;
  const queue = yield* load(root, requester);
  queue.requester = requester;
  for (const item of queue.items.values())
    if (unreached && isUnreached(item)) {
      const { message: _, ...rest } = item;
      queue.items.set(
        item.itemId,
        unreached === "retry" ? { ...rest, state: "waiting" } : { ...item, dismissed: true },
      );
      if (unreached === "dismiss") {
        queue.requesters.delete(item.itemId);
        queue.filers.delete(item.itemId);
      }
    }
  if (unreached === "dismiss") return yield* announce(queue);
  if (publisher || terms)
    return yield* watchPublisher(queue, publisher ?? { kind: "terms", ...terms! }, !publisher);
  const keys = new Set<string>();
  if (signedIn) {
    for (const { accountId, profileId } of signedIn) {
      keys.add(needKey({ kind: "sign-in", accountId, profileId }));
      // A queue written by an older version recorded only the account.
      keys.add(needKey({ kind: "sign-in", accountId }));
    }
    if (connectedUniversity) keys.add(needKey({ kind: "university" }));
  } else if (allowedAccount) {
    keys.add(needKey({ kind: "access", accountId: allowedAccount }));
  } else if (!unreached) {
    // Older clients send only the project root.
    queue.acted += 1;
    const legacyChecks = new Set<string>();
    for (const item of queue.items.values()) {
      if (item.state !== "needs-you" || !item.needed) continue;
      if (item.needed.kind === "check") legacyChecks.add(needKey(item.needed));
      else if (!item.needed.tabId) keys.add(needKey(item.needed));
    }
    // A legacy client opens the link in its own browser before sending this event.
    if (legacyChecks.size)
      yield* Effect.sleep("1 minute").pipe(
        Effect.andThen(release(queue, legacyChecks)),
        Effect.forkDetach,
      );
  }
  yield* release(queue, keys, unreached === "retry");
});

export const waitingPaperRoots = Effect.fn("Papers.queue.waitingRoots")(function* () {
  // Unfinished, not only waiting on the person: an attempt underway may yet ask for what was done.
  const loaded = [...queues.values()].filter(unfinished).map(({ root }) => root);
  const stored = (yield* unfinishedRoots).filter((root) => !queues.has(root));
  return [...loaded, ...stored];
});

/** After a restart, what every project's papers wait for shows again; they go on when opened. */
export const showUnfinishedPapers = Effect.fn("Papers.queue.showUnfinished")(function* (
  requester: PaperRequester,
) {
  for (const root of yield* unfinishedRoots)
    yield* load(root, requester).pipe(Effect.flatMap(announce), Effect.ignore);
});

export const paperQueueRunning = (root: string) => queues.get(root)?.running === true;

/** A project's papers as they stand. */
export const listPapers = Effect.fn("Papers.queue.list")(function* (root: string) {
  const known = queues.get(root);
  if (known) return [...known.items.values()];
  const stored = yield* readStored(root);
  return Option.isSome(stored) ? stored.value.items : [];
});

/** Picks up a list a restart interrupted, and shows it again. */
export const resumePapers = Effect.fn("Papers.queue.resume")(function* (
  root: string,
  requester: PaperRequester,
) {
  const known = queues.get(root);
  // Opening Activity on an active or settled list is a read. A restart still restores the queue.
  if (
    known &&
    (known.running || ![...known.items.values()].some((item) => item.state === "waiting"))
  )
    return activityItems(known);
  const queue = yield* load(root, requester);
  yield* announce(queue);
  yield* ensureRunning(queue);
  return activityItems(queue);
});

/** The paper's state once it stops waiting, or undefined if it's still waiting by the deadline. */
export const waitForPaper = Effect.fn("Papers.queue.wait")(function* (
  root: string,
  itemId: string,
  patience: Duration.Input,
) {
  const settled = Effect.gen(function* () {
    while (true) {
      const item = queues.get(root)?.items.get(itemId);
      if (item === undefined || item.state !== "waiting") return item;
      yield* Effect.sleep("1 second");
    }
  });
  return Option.getOrUndefined(yield* settled.pipe(Effect.timeoutOption(patience)));
});
