// oxlint-disable effecttsgo/node-builtin-import -- Digests of synthetic saved PDFs.
import * as NodeCrypto from "node:crypto";
import { nestedStorage } from "@scientfactory/scient-sources/project-files";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { userRunInvocation } from "../accounts/checkAccounts.ts";
import { BrowserTabNoteBoard, BrowserTabNotes } from "../../telemetry/BrowserTabNotes.ts";
import { fetchFromPage } from "./paperFetch.ts";
import {
  AccountId,
  AccountsError,
  type PaperQueueSummary,
} from "@t3tools/contracts/scient/accounts";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewTabId } from "@t3tools/contracts/preview";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { vi } from "vite-plus/test";
import { AccountsService } from "../accounts/AccountsService.ts";
import { fakeAccounts } from "../accounts/Accounts.testkit.ts";
import type * as PaperAttempt from "./paperAttempt.ts";
import {
  continuePapers,
  listPapers,
  paperQueueRunning,
  requestPapers,
  resumePapers,
  showUnfinishedPapers,
  waitingPaperRoots,
  waitForPaper,
  type PaperRequester,
} from "./paperQueue.ts";
import { recordQueue, recordedQueue } from "./paperCheckpoint.ts";
import { paperJobStatus, waitForPaperJob } from "./paperJobStatus.ts";
import { attachSourcePdf } from "../sources/ScientSourcesCoordinator.ts";
import { initializeScientProject } from "@scientfactory/project-init";
import type { ScientSourceCandidate } from "@scientfactory/scient-sources";
import { importScientSource, listScientSourceRecords } from "@scientfactory/scient-sources/store";
import {
  scientLibraryLocation,
  scientLibraryRootFor,
} from "@scientfactory/scient-sources/library-root";
import {
  updateNestedLibrary,
  readScientProjectPins,
} from "@scientfactory/scient-sources/project-pins";
import { sourceAttachmentAbsolutePath } from "@scientfactory/scient-sources/store";
import { ServerConfig } from "../../config.ts";
import {
  SourceIdentifierLookup,
  verifiableSourceIdentifier,
  type ResolveSourceIdentifier,
} from "../sources/SourceIdentifierResolver.ts";
import { ScientSourcesBackend } from "../sources/SourcesBackend.ts";

const fetched = vi.hoisted(() => ({
  calls: [] as Array<{ doi: string | undefined; requester: PaperRequester }>,
  /** Whether each attempt was told only to look, never to start a sign-in. */
  passive: [] as Array<boolean>,
  /** A paper whose DOI ends in "later" needs the person until this is set. */
  released: false,
  /** A paper whose DOI ends in "slow" says it started, then waits for this. */
  slow: Promise.resolve(),
  started: () => {},
}));

// vi.mock factories are hoisted above this file's imports, so they import what they use.
/** No real fetching: each paper ends as its DOI says, and who it ran as is kept. */
vi.mock("./paperAttempt.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof PaperAttempt>();
  const { gen, promise } = await import("effect/Effect");
  const fetchOnePaper: typeof actual.fetchOnePaper = (asked, requester, savedBefore, options) =>
    gen(function* () {
      fetched.calls.push({ doi: asked.doi, requester });
      fetched.passive.push(options?.passive === true);
      const paper = { landingUrl: `https://doi.org/${asked.doi}`, openAccess: [] };
      const before = yield* savedBefore({
        ...paper,
        ...(asked.doi ? { doi: asked.doi } : {}),
        title: "A preprint",
      });
      if (before)
        return {
          state: "saved" as const,
          paper,
          path: before.path,
          route: "saved-before" as const,
          published: before.version === "published",
          version: before.version,
        };
      if (asked.doi?.includes("signs-in-then") && !options?.passive) yield* options!.onSignIn!;
      if (asked.doi?.endsWith("browser-down")) {
        fetched.started();
        return yield* new AccountsError({ reason: "unavailable", message: "Page unavailable." });
      }
      const later = asked.doi?.endsWith("later") === true;
      if (asked.doi?.endsWith("preprint") || (later && fetched.released))
        return {
          state: "saved" as const,
          paper: { ...paper, doi: asked.doi, title: "A preprint" },
          bytes: Buffer.from("%PDF-1.7\npreprint\n"),
          route: "open-access" as const,
          published: false,
          version: "preprint" as const,
        };
      // A paper whose DOI ends in "signs-in" starts a sign-in, then waits like a slow one.
      if (asked.doi?.endsWith("signs-in") && !options?.passive) yield* options!.onSignIn!;
      // Exercise the pre-submit checkpoint without ever creating a network request.
      if (asked.doi?.endsWith("no-checkpoint") && !options?.passive) {
        const intent = yield* Effect.isSuccess(options!.onSignIn!);
        if (intent) fetched.started();
        return {
          state: "no-access" as const,
          message: intent ? "Would have submitted" : "Stopped before submission",
        };
      }
      if (asked.doi?.endsWith("slow") || asked.doi?.endsWith("signs-in")) {
        fetched.started();
        yield* promise(() => fetched.slow);
      }
      return asked.doi?.endsWith("needs-you") ||
        asked.doi?.endsWith("slow") ||
        asked.doi?.endsWith("signs-in") ||
        later
        ? {
            state: "needs-you" as const,
            paper,
            message: "Sign in.",
            needed: { kind: "sign-in" as const, site: "Fixture University" },
          }
        : { state: "not-found" as const, message: "Not found." };
    });
  return { ...actual, fetchOnePaper };
});

const environmentId = EnvironmentId.make("env-fixture");
const user: PaperRequester = { environmentId, browser: true };
const agent: PaperRequester = {
  environmentId,
  threadId: ThreadId.make("thread-fixture"),
  browser: true,
};
const otherAgent: PaperRequester = { ...agent, threadId: ThreadId.make("thread-other") };

const queueFile = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return path.join(root, ".scient", "papers", "queue.json");
  });

const readQueue = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return JSON.parse(yield* fs.readFileString(yield* queueFile(root)));
  });

/** A project no queue in memory knows yet, as after a restart, holding this queue file. */
const restarted = (stored: unknown) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
    const file = yield* queueFile(root);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, JSON.stringify(stored));
    yield* recordQueue(root, JSON.stringify(stored));
    return root;
  });

/** A Library source for this DOI, with no PDF yet. */
const sourceFor = (root: string, doi: string) =>
  Effect.promise(async () => {
    await initializeScientProject({ root });
    const candidate: ScientSourceCandidate = {
      sourceKey: "fixture",
      type: "article",
      customType: null,
      title: "A source waiting for its PDF",
      creators: [],
      issuedRaw: null,
      issuedYear: null,
      identifiers: [{ scheme: "doi", value: doi }],
      abstract: null,
      containerTitle: null,
      publisher: null,
      volume: null,
      issue: null,
      pages: null,
      language: null,
      url: null,
      tags: [],
      externalReferences: [],
      fieldProvenance: [],
      pdfAvailable: false,
      pdfFileName: null,
      pdfAttachmentCount: 0,
    };
    const { record } = await importScientSource({ root, operationId: "fixture", candidate });
    return { sourceId: record!.sourceId, expectedRevision: record!.revision };
  });

/** Runs a test whose `settled` waits until the queue has stored and shown nothing waiting. */
const withServices = <A, E>(
  test: (
    settled: (root: string) => Effect.Effect<void>,
    nextSummary: Effect.Effect<PaperQueueSummary>,
  ) => Effect.Effect<
    A,
    E,
    | FileSystem.FileSystem
    | Path.Path
    | AccountsService
    | HttpClient.HttpClient
    | PreviewAutomationBroker
    | Scope.Scope
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-state-" });
    const announced = yield* Queue.unbounded<PaperQueueSummary>();
    const path = yield* Path.Path;
    // Two papers ending together can both announce nothing waiting; only the list itself says so.
    const nothingWaiting = (root: string) =>
      listPapers(root).pipe(
        Effect.map((items) => items.every((item) => item.state !== "waiting")),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.orDie,
      );
    const settled = (root: string): Effect.Effect<void> =>
      Queue.take(announced).pipe(
        Effect.flatMap((summary) =>
          summary.root === root && summary.waiting === 0
            ? nothingWaiting(root).pipe(
                Effect.flatMap((done) => (done ? Effect.void : settled(root))),
              )
            : settled(root),
        ),
        // A previous summary can arrive after both jobs have changed their in-memory
        // state. The last worker still owns the receipt directory until its writes finish.
        Effect.andThen(() =>
          Effect.promise(() =>
            vi.waitFor(() => expect(paperQueueRunning(root)).toBe(false), {
              interval: 10,
              timeout: 5000,
            }),
          ),
        ),
      );
    return yield* test(settled, Queue.take(announced)).pipe(
      Effect.provideService(ScientSourcesBackend, "project"),
      Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
      Effect.provideService(AccountsService, {
        ...fakeAccounts().service,
        setPaperQueue: (summary) => Queue.offer(announced, summary).pipe(Effect.asVoid),
      }),
      // The fetching is stubbed, so neither the network nor the browser is ever reached.
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("no network in this test")),
      ),
      Effect.provideService(
        PreviewAutomationBroker,
        PreviewAutomationBroker.of({
          connect: () => Effect.succeed(Stream.empty),
          focusHost: () => Effect.void,
          respond: () => Effect.void,
          invoke: () => Effect.die("no browser in this test"),
        }),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("keeps an agent's limited access across a restart, whoever resumes the queue", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      const [item] = yield* requestPapers(root, [{ doi: "10.1/needs-you" }], agent);
      yield* settled(root);
      const stored = yield* readQueue(root);
      // Waiting on the person, it keeps its requester for when it runs again.
      expect(stored.requesters).toEqual({ [item!.itemId]: agent });

      const interrupted = {
        ...stored,
        items: stored.items.map(({ itemId, doi }: { itemId: string; doi: string }) => ({
          itemId,
          doi,
          state: "waiting",
        })),
      };
      const fresh = yield* restarted(interrupted);
      expect(yield* listPapers(fresh)).toEqual(interrupted.items);
      fetched.calls.length = 0;
      yield* resumePapers(fresh, user);
      yield* settled(fresh);
      expect(fetched.calls).toEqual([{ doi: "10.1/needs-you", requester: agent }]);
    }),
  ),
);

it.effect("a verified login resumes only its own papers, with their original requester", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const accountId = AccountId.make("acc_university-a");
      const root = yield* restarted({
        items: [
          {
            itemId: "one",
            doi: "10.1/check-needs-you",
            state: "needs-you",
            needed: { kind: "check", site: "journal.test", profileId: "work" },
          },
          {
            itemId: "two",
            doi: "10.1/login-needs-you",
            state: "needs-you",
            needed: { kind: "sign-in", accountId, site: "Fixture University", profileId: "main" },
          },
          {
            itemId: "four",
            doi: "10.1/other-profile",
            state: "needs-you",
            needed: { kind: "sign-in", accountId, site: "Fixture University", profileId: "work" },
          },
          {
            itemId: "three",
            doi: "10.1/other-needs-you",
            state: "needs-you",
            needed: { kind: "sign-in", accountId: "acc_university-b", site: "Other University" },
          },
        ],
        requesters: { one: agent, two: otherAgent, three: agent },
      });
      fetched.calls.length = 0;
      fetched.passive.length = 0;
      yield* continuePapers(root, user, { signedIn: [{ accountId, profileId: "main" }] });
      yield* settled(root);
      expect(fetched.calls).toEqual([{ doi: "10.1/login-needs-you", requester: otherAgent }]);
      expect(fetched.passive).toEqual([true]);
    }),
  ),
);

it.effect.each(["institution", "PDF"])("resumes only the matching check after %s", (end) =>
  withServices((settled) =>
    Effect.gen(function* () {
      const tabId = PreviewTabId.make("publisher-1");
      const publisher = {
        kind: "check" as const,
        site: "sciencedirect.com",
        profileId: "main",
        tabId,
      };
      const openUrl = "https://www.sciencedirect.com/science/article/pii/S0140673624007694";
      const shown = {
        url: end === "PDF" ? `${openUrl}/pdfft?crasolve=1` : openUrl,
        title: "Article",
        status: 200,
        pdf: false,
        pdfUrl: null as string | null,
        login: false,
        challenge: true,
        terms: false,
        institutionUrl: null as string | null,
        buy: false,
      };
      const operations: string[] = [];
      const broker = PreviewAutomationBroker.of({
        connect: () => Effect.succeed(Stream.empty),
        focusHost: () => Effect.void,
        respond: () => Effect.void,
        invoke: <A>(request: { readonly operation: string; readonly tabId?: string }) =>
          Effect.sync(() => {
            operations.push(request.operation);
            if (request.operation === "open") return { tabId, downloads: [] } as A;
            expect(request.tabId).toBe(tabId);
            if (request.operation === "status")
              return { tabId, tabs: [{ tabId, profileId: "main" }] } as A;
            return (request.operation === "evaluate" ? shown : undefined) as A;
          }),
      });
      const job = yield* fetchFromPage({
        url: openUrl,
        profileId: "main",
        caller: {
          kind: "paper",
          scope: {
            threadId: ThreadId.make("scient-paper-get"),
            projectId: undefined,
            unattended: true,
          },
          requester: {},
        },
        accept: () => Effect.succeed("the-paper" as const),
      }).pipe(
        Effect.provideService(PreviewAutomationBroker, broker),
        Effect.provideService(BrowserTabNotes, new BrowserTabNoteBoard()),
        Effect.provideService(
          AgentInvocationContext,
          userRunInvocation(ThreadId.make("scient-paper-get"), environmentId),
        ),
        Effect.forkChild,
      );
      yield* TestClock.adjust("25 seconds");
      expect(yield* Fiber.join(job)).toMatchObject({ tabId, reason: "bot-check" });
      const root = yield* restarted({
        items: [
          {
            itemId: "one",
            doi: "10.1/one",
            state: "needs-you",
            needed: { ...publisher, openUrl },
          },
          {
            itemId: "also",
            doi: "10.1/also",
            state: "needs-you",
            // The earlier challenge was lost on restart. One live check serves both papers.
            needed: { ...publisher, openUrl, tabId: end === "PDF" ? "expired" : tabId },
          },
          {
            itemId: "two",
            doi: "10.1/two",
            state: "needs-you",
            needed: { ...publisher, openUrl, profileId: "work", tabId: "publisher-2" },
          },
        ],
        requesters: { one: agent, also: otherAgent, two: otherAgent },
      });
      fetched.calls.length = 0;
      const open = continuePapers(root, user, { publisher }).pipe(
        Effect.provideService(PreviewAutomationBroker, broker),
      );
      yield* open;
      const activity = yield* resumePapers(root, user);
      expect(activity.find((row) => row.itemId === "also")?.needed?.tabId).toBe(tabId);
      expect(activity.find((row) => row.itemId === "two")?.needed?.tabId).toBeUndefined();
      const [duplicate] = yield* requestPapers(root, [{ doi: "10.1/one", library: true }], agent);
      expect(duplicate).toMatchObject({ state: "needs-you", library: true, needed: { tabId } });
      yield* open;
      yield* TestClock.adjust("6 seconds");
      shown.challenge = false;
      shown.url = "https://other.test/article";
      shown.pdfUrl = "https://other.test/article.pdf";
      yield* TestClock.adjust("6 seconds");
      expect(fetched.calls).toEqual([]);
      expect(operations).not.toContain("close");
      shown.pdfUrl = null;
      if (end === "PDF") {
        shown.pdf = true;
        shown.url = "https://pdf.sciencedirectassets.com/271074/1-s2.0-S0000000000000000/main.pdf";
        yield* TestClock.adjust("6 seconds");
        expect(fetched.calls).toEqual([]);
        expect(operations).not.toContain("close");
        shown.url =
          "https://pdf.sciencedirectassets.com/271074/1-s2.0-S0140673624X00203/1-s2.0-S0140673624007694/main.pdf?temporary=1";
      } else {
        shown.url = openUrl;
        shown.institutionUrl = openUrl + "/access";
      }
      yield* TestClock.adjust("6 seconds");
      expect(operations.filter((op) => op === "close" || op === "open")).toEqual(["open", "close"]);
      yield* settled(root);
      expect(fetched.calls.toSorted((a, b) => a.doi!.localeCompare(b.doi!))).toEqual([
        { doi: "10.1/also", requester: otherAgent },
        { doi: "10.1/one", requester: agent },
      ]);
    }),
  ),
);

it.effect("runs a paper from an older queue file with free copies only", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const root = yield* restarted({
        items: [{ itemId: "item-older", doi: "10.1/older", state: "waiting" }],
      });
      fetched.calls.length = 0;
      yield* resumePapers(root, user);
      yield* settled(root);
      expect(fetched.calls).toEqual([
        { doi: "10.1/older", requester: { environmentId, browser: false } },
      ]);
    }),
  ),
);

it.effect("asked again, a paper that waited for the person tries again as whoever asked", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      yield* requestPapers(root, [{ doi: "10.1/needs-you" }], agent);
      yield* settled(root);
      fetched.calls.length = 0;
      yield* requestPapers(root, [{ doi: "10.1/needs-you" }], otherAgent);
      yield* settled(root);
      expect(fetched.calls).toEqual([{ doi: "10.1/needs-you", requester: otherAgent }]);
      // The user's own request stays theirs when an agent asks for the same paper.
      const mine = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      yield* requestPapers(mine, [{ doi: "10.1/needs-you" }], user);
      yield* settled(mine);
      fetched.calls.length = 0;
      yield* requestPapers(mine, [{ doi: "10.1/needs-you" }], agent);
      yield* settled(mine);
      expect(fetched.calls).toEqual([{ doi: "10.1/needs-you", requester: user }]);
    }),
  ),
);

it.effect(
  "an attempt that began before the user acted doesn't leave its paper waiting on them",
  () =>
    withServices((settled) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
        const slow = Promise.withResolvers<void>();
        fetched.slow = slow.promise;
        fetched.calls.length = 0;
        const started = Promise.withResolvers<void>();
        fetched.started = started.resolve;
        yield* requestPapers(root, [{ doi: "10.1/slow" }], agent);
        yield* Effect.promise(() => started.promise);
        // A sign-in finishing now finds this project, though nothing waits on the user yet.
        expect(yield* waitingPaperRoots()).toContain(root);
        // The user connects while the first attempt is still out; it then comes back unanswered.
        yield* continuePapers(root, user);
        fetched.slow = Promise.resolve();
        slow.resolve();
        yield* settled(root);
        // So it goes once more, as its requester, instead of waiting on what was just done.
        expect(fetched.calls).toEqual([
          { doi: "10.1/slow", requester: agent },
          { doi: "10.1/slow", requester: agent },
        ]);
      }),
    ),
);

it.effect("reuses only a copy it recorded for this paper, with its version", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      yield* requestPapers(root, [{ doi: "10.1/preprint" }], agent);
      yield* settled(root);
      yield* requestPapers(root, [{ doi: "10.1/preprint" }, { doi: "10.1/other" }], user);
      yield* settled(root);
      expect(yield* listPapers(root)).toMatchObject([
        { doi: "10.1/preprint", route: "saved-before", published: false, version: "preprint" },
        { doi: "10.1/other", state: "not-found" },
      ]);
      // Replaced since, the file is no longer the copy it saved.
      yield* fs.writeFileString(path.join(root, "papers", "A-preprint.pdf"), "%PDF-1.7\nother\n");
      // Asked for alone, the paper it lists as saved is fetched again too.
      const [again] = yield* requestPapers(root, [{ doi: "10.1/preprint" }], user);
      yield* settled(root);
      expect(
        (yield* listPapers(root)).find(({ itemId }) => itemId === again?.itemId),
      ).toMatchObject({
        route: "open-access",
      });
      // A file of the same name the queue didn't save, that doesn't read as this paper, isn't it.
      const elsewhere = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      yield* fs.makeDirectory(path.join(elsewhere, "papers"));
      yield* fs.writeFileString(path.join(elsewhere, "papers", "A-preprint.pdf"), "not a PDF");
      yield* requestPapers(elsewhere, [{ doi: "10.1/preprint" }], agent);
      yield* settled(elsewhere);
      expect(yield* listPapers(elsewhere)).toMatchObject([
        { route: "open-access", path: "papers/A-preprint-2.pdf" },
      ]);
    }),
  ),
);

it.effect("leaves a queue file it can't read alone, and says so", () =>
  withServices(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      // Not a file it can read: a folder where the queue file goes.
      yield* fs.makeDirectory(yield* queueFile(root), { recursive: true });
      const failed = yield* requestPapers(root, [{ doi: "10.1/x" }], agent).pipe(Effect.flip);
      expect(failed.message).toBe("This project's paper list can't be read.");
      expect((yield* fs.stat(yield* queueFile(root))).type).toBe("Directory");
    }),
  ),
);

it.effect("sets an unreadable queue file aside instead of overwriting it", () =>
  withServices(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* restarted("{ not json");
      expect(yield* listPapers(root)).toEqual([]);
      expect(yield* fs.readFileString(`${yield* queueFile(root)}.unreadable`)).toBe(
        JSON.stringify("{ not json"),
      );
    }),
  ),
);

it.effect("retries an unreached paper as whoever asked, and forgets them once it's saved", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      yield* requestPapers(root, [{ doi: "10.1/gone" }], agent);
      yield* settled(root);
      expect((yield* readQueue(root)).items).toMatchObject([
        { doi: "10.1/gone", state: "not-found" },
      ]);
      // The person's Retry runs it as the agent that asked, with that agent's access.
      fetched.calls.length = 0;
      yield* continuePapers(root, user, { unreached: "retry" });
      yield* settled(root);
      expect(fetched.calls).toEqual([{ doi: "10.1/gone", requester: agent }]);
      const saved = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      yield* requestPapers(saved, [{ doi: "10.1/preprint" }], agent);
      yield* settled(saved);
      expect((yield* readQueue(saved)).requesters).toEqual({});
    }),
  ),
);

/** Every identifier resolves to the same registry record. */
const foundInRegistry: ResolveSourceIdentifier = async (identifiers) => {
  const identifier = verifiableSourceIdentifier(identifiers)!;
  return {
    status: "found",
    identifier,
    retrievedAt: "2026-11-10T00:00:00.000Z",
    metadata: {
      type: "article",
      title: "The registry's title",
      creators: [],
      issuedRaw: "2026",
      issuedYear: 2026,
      identifiers: [identifier],
      abstract: "An abstract, so no enrichment is looked up.",
      abstractSections: [],
      containerTitle: null,
      publisher: null,
      volume: null,
      issue: null,
      pages: null,
      language: null,
      url: null,
    },
  };
};

it.effect("files a paper asked for the Library on a new source, credited to the agent", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      yield* Effect.promise(() => initializeScientProject({ root }));
      yield* requestPapers(root, [{ doi: "10.1/preprint", library: true }], agent);
      yield* settled(root);

      const records = yield* Effect.promise(() => listScientSourceRecords(root));
      expect(records).toMatchObject([
        {
          title: "The registry's title",
          origin: { actor: "agent", intake: "paper" },
          verification: { state: "verified" },
          attachments: [{ retrieval: { route: "open-access", version: "preprint" } }],
        },
      ]);
      expect(yield* listPapers(root)).toMatchObject([
        {
          state: "saved",
          version: "preprint",
          path: "papers/A-preprint.pdf",
          sourceId: records[0]!.sourceId,
        },
      ]);
    }).pipe(Effect.provideService(SourceIdentifierLookup, foundInRegistry)),
  ),
);

it.effect("on the library backend, files a paper on a library record pinned in its project", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-state-" });
      yield* Effect.promise(() => initializeScientProject({ root }));
      yield* requestPapers(root, [{ doi: "10.1/preprint", library: true }], agent).pipe(
        Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
        Effect.provideService(ScientSourcesBackend, "library"),
      );
      yield* settled(root);

      const library = scientLibraryLocation(scientLibraryRootFor(stateDir));
      const records = yield* Effect.promise(() => listScientSourceRecords(library));
      expect(records).toMatchObject([
        { title: "The registry's title", origin: { actor: "agent", intake: "paper" } },
      ]);
      const pdf = sourceAttachmentAbsolutePath(library, records[0]!.attachments[0]!);
      expect(pdf.startsWith(path.join(library.root, "files"))).toBe(true);
      expect(yield* fs.exists(pdf)).toBe(true);
      expect(yield* Effect.promise(() => readScientProjectPins(root))).toMatchObject([
        { sourceId: records[0]!.sourceId },
      ]);
      expect(yield* fs.exists(path.join(root, ".scient", "sources", "records"))).toBe(false);
    }).pipe(Effect.provideService(SourceIdentifierLookup, foundInRegistry)),
  ),
);

it.effect("files a waiting paper on the source a later request names", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      const source = yield* sourceFor(root, "10.1/later");
      yield* requestPapers(root, [{ doi: "10.1/later" }], user);
      yield* settled(root);
      yield* requestPapers(root, [{ doi: "10.1/later", source }], agent);
      yield* settled(root);
      fetched.released = true;
      yield* continuePapers(root, user);
      yield* settled(root);

      expect(yield* listPapers(root)).toMatchObject([
        { state: "saved", sourceId: source.sourceId },
      ]);
      expect(yield* Effect.promise(() => listScientSourceRecords(root))).toMatchObject([
        { sourceId: source.sourceId, updatedBy: "agent", attachments: [{}] },
      ]);
    }),
  ),
);

it.effect("keeps the credit of a named source when a Library request joins it", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      const source = yield* sourceFor(root, "10.1/joined-later");
      fetched.released = false;
      yield* requestPapers(root, [{ doi: "10.1/joined-later", source }], user);
      yield* settled(root);
      yield* requestPapers(root, [{ doi: "10.1/joined-later", library: true }], agent);
      yield* settled(root);
      fetched.released = true;
      yield* continuePapers(root, user);
      yield* settled(root);

      expect(yield* Effect.promise(() => listScientSourceRecords(root))).toMatchObject([
        { sourceId: source.sourceId, updatedBy: "user", attachments: [{}] },
      ]);
    }),
  ),
);

it.effect(
  "on the library backend, files a paper on a library record pinned only in the selected sublibrary",
  () =>
    withServices((settled) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-state-" });
        yield* Effect.promise(() => initializeScientProject({ root }));
        const libraryId = yield* Effect.promise(() =>
          updateNestedLibrary(root, { name: "Course", parent: "." }),
        );
        yield* requestPapers(
          root,
          [{ libraryId, doi: "10.1/preprint", library: true }],
          agent,
        ).pipe(
          Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
          Effect.provideService(ScientSourcesBackend, "library"),
        );
        yield* settled(root);

        const library = scientLibraryLocation(scientLibraryRootFor(stateDir));
        const records = yield* Effect.promise(() => listScientSourceRecords(library));
        expect(records).toMatchObject([
          { title: "The registry's title", origin: { actor: "agent", intake: "paper" } },
        ]);
        const pdf = sourceAttachmentAbsolutePath(library, records[0]!.attachments[0]!);
        expect(pdf.startsWith(path.join(library.root, "files"))).toBe(true);
        expect(yield* fs.exists(pdf)).toBe(true);
        expect(yield* Effect.promise(() => readScientProjectPins(root))).toEqual([]);
        expect(
          yield* Effect.promise(() => readScientProjectPins(nestedStorage(root, libraryId))),
        ).toMatchObject([{ sourceId: records[0]!.sourceId }]);
        expect(yield* fs.exists(path.join(root, ".scient", "sources", "records"))).toBe(false);
      }).pipe(Effect.provideService(SourceIdentifierLookup, foundInRegistry)),
    ),
);

it.effect("retains the saved record and reports a failed sublibrary pin", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-state-" });
      yield* Effect.promise(() => initializeScientProject({ root }));
      const libraryId = yield* Effect.promise(() =>
        updateNestedLibrary(root, { name: "Course", parent: "." }),
      );
      yield* fs.makeDirectory(
        path.join(nestedStorage(root, libraryId), ".scient", "library", "pins.json"),
        { recursive: true },
      );
      yield* requestPapers(root, [{ libraryId, doi: "10.1/preprint", library: true }], agent).pipe(
        Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
        Effect.provideService(ScientSourcesBackend, "library"),
      );
      yield* settled(root);

      const library = scientLibraryLocation(scientLibraryRootFor(stateDir));
      const records = yield* Effect.promise(() => listScientSourceRecords(library));
      expect(records).toMatchObject([
        { title: "The registry's title", origin: { actor: "agent", intake: "paper" } },
      ]);
      expect((yield* readQueue(root)).items).toMatchObject([
        {
          state: "saved",
          sourceId: records[0]!.sourceId,
          message: expect.stringContaining("Saved in the Library"),
        },
      ]);
    }).pipe(Effect.provideService(SourceIdentifierLookup, foundInRegistry)),
  ),
);

/** An agent's request from one run, the identity a WhatsApp continuation is matched by. */
const runOf = (name: string) => ({
  threadId: ThreadId.make("thread-fixture"),
  runId: RunId.make(`run-${name}`),
});
const asRun = (name: string): PaperRequester => ({ ...agent, ...runOf(name) });

it.effect.each(["published", "both", "fallback", "staged", "replaced", "damaged"] as const)(
  "recovers the exact collision destination after an interruption (%s)",
  (when) =>
    withServices((settled) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const original = "papers/A-preprint.pdf";
        const second = "papers/A-preprint-2.pdf";
        yield* fs.makeDirectory(path.join(root, "papers"));
        yield* fs.writeFileString(path.join(root, original), "existing");
        const file = yield* queueFile(root);
        let snapshot = "";
        let recorded = false;
        let stage = "";
        // Capture the last durable state at the link or its exclusive-write fallback.
        const [item] = yield* requestPapers(root, [{ doi: "10.1/preprint" }], agent).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            link: (from, to) =>
              fs.link(when === "fallback" ? `${from}.missing` : from, to).pipe(
                Effect.onExit(() =>
                  Effect.gen(function* () {
                    stage = path.basename(from);
                    snapshot = yield* fs.readFileString(file);
                    recorded = yield* recordedQueue(root, snapshot);
                  }).pipe(Effect.orDie),
                ),
              ),
          }),
        );
        yield* settled(root);
        expect(recorded).toBe(true);
        const bytes = yield* fs.readFile(path.join(root, second));
        const crashed = JSON.parse(snapshot);
        expect(crashed.recovery[item!.itemId]?.publishing).toMatchObject({
          path: second,
          staged: {
            file: stage,
            byteLength: bytes.byteLength,
            sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
          },
        });
        const fresh = yield* restarted(crashed);
        yield* fs.makeDirectory(path.join(fresh, "papers"));
        yield* fs.writeFileString(path.join(fresh, original), "existing");
        const changed = Buffer.from(bytes);
        changed[changed.length - 1] = 42;
        const published = when === "published" || when === "fallback" || when === "both";
        if (when !== "staged")
          yield* fs.writeFile(path.join(fresh, second), published ? bytes : changed);
        const incoming = path.join(fresh, ".scient", "papers", "incoming");
        if (when === "both") {
          yield* fs.makeDirectory(incoming);
          yield* fs.link(path.join(fresh, second), path.join(incoming, stage));
        } else if (!published) {
          yield* fs.makeDirectory(incoming);
          yield* fs.writeFile(path.join(incoming, stage), when === "damaged" ? changed : bytes);
          // Sweeping old scratch files must spare the copy an interrupted save still needs.
          yield* fs.utimes(path.join(incoming, stage), 0, 0);
          yield* TestClock.adjust("2 days");
        }
        fetched.calls.length = 0;
        yield* resumePapers(fresh, user);
        yield* settled(fresh);
        const replaced = when === "replaced" || when === "damaged";
        const expected = replaced ? "papers/A-preprint-3.pdf" : second;
        expect(fetched.calls).toHaveLength(when === "damaged" ? 1 : 0);
        expect(yield* listPapers(fresh)).toMatchObject([
          { state: "saved", path: expected, route: "open-access", version: "preprint" },
        ]);
        expect(yield* fs.readFile(path.join(fresh, expected))).toEqual(bytes);
        expect(yield* fs.readFileString(path.join(fresh, original))).toBe("existing");
        if (replaced) expect(yield* fs.readFile(path.join(fresh, second))).toEqual(changed);
        expect(yield* fs.readDirectory(path.join(fresh, "papers"))).toHaveLength(replaced ? 3 : 2);
        if (when === "both") expect(yield* fs.readDirectory(incoming)).toEqual([]);
        expect((yield* readQueue(fresh)).recovery).toEqual({});
      }),
    ),
);

it.effect.each(["papers", ".scient/papers/incoming"] as const)(
  "never publishes a PDF through a redirected %s directory",
  (folder) =>
    withServices((settled) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const outside = yield* fs.makeTempDirectoryScoped();
        const dir = path.join(root, folder);
        yield* fs.makeDirectory(path.dirname(dir), { recursive: true });
        yield* fs.symlink(outside, dir);
        yield* requestPapers(root, [{ doi: "10.1/preprint" }], agent);
        yield* settled(root);
        expect(yield* listPapers(root)).toMatchObject([{ state: "no-access" }]);
        expect(yield* fs.readDirectory(outside)).toEqual([]);
      }),
    ),
);

it.effect.each(["user", "agent", "download-only", "library"] as const)(
  "keeps a stopped filing separate unless a new request names it (%s)",
  (when) =>
    withServices((settled) =>
      Effect.gen(function* () {
        const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const registry = (yield* (yield* AccountsService).signInAttempts).privateSignIns;
        const job = { ...runOf("filer"), storeId: "store", self: "synthetic-owner" };
        registry.jobs([job]);
        const filer = { ...asRun("filer"), selfJob: registry.jobTag(job)! };
        const doi = "10.1/retry-later";
        const source = when === "library" ? undefined : yield* sourceFor(root, doi);
        if (!source) yield* Effect.promise(() => initializeScientProject({ root }));
        const ask = source ? { doi, source } : { doi, library: true };
        fetched.released = false;
        yield* requestPapers(root, [ask], filer);
        yield* settled(root);
        expect(yield* listPapers(root)).toMatchObject([{ state: "needs-you" }]);
        registry.jobs([]);
        fetched.released = true;
        yield* requestPapers(
          root,
          [when === "download-only" ? { doi } : ask],
          when === "agent" ? otherAgent : user,
        );
        yield* settled(root);
        const [saved] = yield* listPapers(root);
        expect(saved?.state).toBe("saved");
        const records = yield* Effect.promise(() => listScientSourceRecords(root));
        if (when === "download-only") {
          expect(saved?.message).toContain("filing request");
          expect(records[0]?.attachments).toHaveLength(0);
        } else {
          expect(saved?.sourceId).toBeDefined();
          expect(records).toMatchObject([
            {
              ...(source
                ? { updatedBy: when === "agent" ? "agent" : "user" }
                : { origin: { actor: "user", intake: "paper" } }),
              attachments: [{}],
            },
          ]);
        }
      }).pipe(Effect.provideService(SourceIdentifierLookup, foundInRegistry)),
    ),
);

it.effect("reuses unindexed, byte-identical PDFs at a colliding filename", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const papers = path.join(root, "papers");
      yield* fs.makeDirectory(papers);
      yield* fs.writeFileString(path.join(papers, "A-preprint.pdf"), "%PDF-1.7\notherdoc\n");
      yield* fs.writeFileString(path.join(papers, "A-preprint-2.pdf"), "%PDF-1.7\npreprint\n");
      yield* requestPapers(root, [{ doi: "10.1/scan-preprint" }], user);
      yield* settled(root);
      expect(yield* listPapers(root)).toMatchObject([
        { state: "saved", path: "papers/A-preprint-2.pdf" },
      ]);
      expect((yield* fs.readDirectory(papers)).sort()).toEqual([
        "A-preprint-2.pdf",
        "A-preprint.pdf",
      ]);
    }),
  ),
);

it.effect.each(["live", "stopped", "relinked", "restart", "metadata", "agent"] as const)(
  "checks a joined self-chat filing separately from its original download (%s)",
  (when) =>
    withServices((settled) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const registry = (yield* (yield* AccountsService).signInAttempts).privateSignIns;
        const job = { ...runOf("filer"), storeId: "store", self: "synthetic-owner" };
        registry.jobs([job]);
        const filer = { ...asRun("filer"), selfJob: registry.jobTag(job)! };
        const doi = "10.1/joined-later";
        const source =
          when === "restart" || when === "metadata" ? undefined : yield* sourceFor(root, doi);
        if (!source) yield* Effect.promise(() => initializeScientProject({ root }));
        fetched.released = false;
        const original = when === "agent" ? otherAgent : user;
        const [item] = yield* requestPapers(root, [{ doi }], original);
        yield* settled(root);
        yield* requestPapers(root, [source ? { doi, source } : { doi, library: true }], filer);
        yield* settled(root);
        const stored = yield* readQueue(root);
        expect(stored.requesters[item!.itemId]).toEqual(original);
        expect(stored.filers[item!.itemId]).toEqual(filer);
        const active = when === "restart" ? yield* restarted(stored) : root;
        if (when === "restart") {
          yield* Effect.promise(() => initializeScientProject({ root: active }));
          registry.jobs([]);
        }
        if (when === "relinked") registry.jobs([{ ...job, storeId: "another" }]);
        if (when === "agent") registry.jobs([]);
        fetched.released = true;
        fetched.calls.length = 0;
        let lookedUp = false;
        yield* continuePapers(active, user).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            link: (from, to) =>
              fs.link(from, to).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (when === "stopped") registry.jobs([]);
                  }),
                ),
              ),
          }),
          Effect.provideService(SourceIdentifierLookup, async (identifiers) => {
            lookedUp = true;
            if (when === "metadata") registry.jobs([]);
            return foundInRegistry(identifiers);
          }),
        );
        yield* settled(active);
        expect(fetched.calls).toEqual([{ doi, requester: original }]);
        expect(lookedUp).toBe(when === "metadata");
        const [saved] = yield* listPapers(active);
        expect(saved).toMatchObject({ state: "saved", path: "papers/A-preprint.pdf" });
        if (when === "live") expect(saved!.sourceId).toBe(source!.sourceId);
        else {
          expect(saved!.sourceId).toBeUndefined();
          expect(saved!.message).toContain("filing request");
          registry.jobs([job]);
          yield* resumePapers(active, user);
          expect((yield* readQueue(active)).filers).toEqual({});
        }
        const records = yield* Effect.promise(() => listScientSourceRecords(active));
        if (source) expect(records[0]!.attachments).toHaveLength(when === "live" ? 1 : 0);
        else expect(records).toHaveLength(0);
      }),
    ),
);

/** A project whose paper was saved and recorded before a restart, its filing unfinished. */
const savedBeforeRestart = (doi: string, attached: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
    const source = yield* sourceFor(root, doi);
    const relative = "papers/Recovered.pdf";
    const bytes = Buffer.from("%PDF-1.7\nrecovered\n");
    yield* fs.makeDirectory(path.join(root, "papers"), { recursive: true });
    yield* fs.writeFile(path.join(root, relative), bytes);
    // The crash came after the PDF went on the source, before the queue said so.
    if (attached)
      yield* Effect.promise(() =>
        attachSourcePdf({
          root,
          sourceId: source.sourceId,
          expectedRevision: source.expectedRevision,
          pdfPath: path.join(root, relative),
          fileName: "Recovered.pdf",
          actor: "agent",
        }),
      );
    const file = yield* queueFile(root);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(
      file,
      JSON.stringify({
        items: [{ itemId: "one", doi, source, state: "waiting" }],
        requesters: { one: asRun("filing") },
        files: {
          [relative]: {
            doi,
            url: `https://doi.org/${doi}`,
            version: "published",
            sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
          },
        },
        recovery: {
          one: {
            publishing: {
              path: relative,
              route: "university",
              published: true,
              version: "published",
              through: "Fixture University",
              paper: { landingUrl: `https://doi.org/${doi}`, doi, title: "Recovered" },
            },
          },
        },
      }),
    );
    yield* recordQueue(root, yield* fs.readFileString(file));
    return { root, source, relative };
  });

it.effect.each([false, true])(
  "files a copy saved before a restart once, never fetching it again (already attached: %s)",
  (attached) =>
    withServices((settled) =>
      Effect.gen(function* () {
        const { root, source, relative } = yield* savedBeforeRestart("10.1/recovered", attached);
        fetched.calls.length = 0;
        yield* resumePapers(root, user);
        yield* settled(root);
        expect(fetched.calls).toEqual([]);
        const records = yield* Effect.promise(() => listScientSourceRecords(root));
        expect(records).toHaveLength(1);
        expect(records[0]!.attachments).toHaveLength(1);
        if (!attached)
          expect(records[0]!.attachments[0]!.retrieval).toEqual({
            route: "university",
            version: "published",
          });
        const [item] = yield* listPapers(root);
        // regression: a filing that finished before the crash read as "this source changed".
        expect(item).toMatchObject({
          state: "saved",
          route: "university",
          through: "Fixture University",
          path: relative,
          sourceId: source.sourceId,
        });
        expect(item!.message).toBeUndefined();
        expect((yield* readQueue(root)).recovery).toEqual({});
      }),
    ),
);

it.effect("fetches a paper again when the copy recorded before a restart was replaced", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, relative } = yield* savedBeforeRestart("10.1/recovered", false);
      yield* fs.writeFileString(path.join(root, relative), "%PDF-1.7\nsomething else\n");
      fetched.calls.length = 0;
      yield* resumePapers(root, user);
      yield* settled(root);
      expect(fetched.calls).toEqual([{ doi: "10.1/recovered", requester: asRun("filing") }]);
    }),
  ),
);

it.effect("after a restart, a sign-in that may have started is looked at, never typed again", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      const slow = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      fetched.slow = slow.promise;
      fetched.started = started.resolve;
      fetched.calls.length = 0;
      fetched.passive.length = 0;
      const requester = asRun("sign-in");
      const [item] = yield* requestPapers(root, [{ doi: "10.1/signs-in" }], requester);
      yield* Effect.promise(() => started.promise);
      // Stored before the sign-in begins, so a crash during it leaves the mark behind.
      const crashed = yield* readQueue(root);
      expect(crashed.recovery).toEqual({ [item!.itemId]: { signInStarted: true } });
      expect(crashed.requesters[item!.itemId]).toEqual(requester);
      fetched.slow = Promise.resolve();
      slow.resolve();
      yield* settled(root);
      // Its end settles it.
      expect((yield* readQueue(root)).recovery).toEqual({});
      expect(yield* paperJobStatus(runOf("sign-in"))).toMatchObject({
        state: "needs-you",
        needs: ["sign-in"],
      });

      const fresh = yield* restarted(crashed);
      yield* resumePapers(fresh, user);
      yield* settled(fresh);
      // The same run's request, so a handoff can still reach its person, but only looking.
      expect(fetched.calls).toEqual([
        { doi: "10.1/signs-in", requester },
        { doi: "10.1/signs-in", requester },
      ]);
      expect(fetched.passive).toEqual([false, true]);
    }),
  ),
);

it.effect("after a restart, an interrupted paper goes on by itself as the run that asked", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* restarted({
        items: [{ itemId: "one", doi: "10.1/interrupted", state: "waiting" }],
        requesters: { one: asRun("restart") },
      });
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-state-" });
      yield* fs.makeDirectory(path.join(stateDir, "papers"));
      yield* fs.writeFileString(
        path.join(stateDir, "papers", "unfinished.json"),
        JSON.stringify([root]),
      );
      fetched.calls.length = 0;
      yield* recordQueue(root, yield* fs.readFileString(yield* queueFile(root))).pipe(
        Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
      );
      // The server shows unfinished papers as the user, who names only the environment.
      yield* showUnfinishedPapers(user).pipe(
        Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
      );
      yield* settled(root);
      expect(fetched.calls).toEqual([{ doi: "10.1/interrupted", requester: asRun("restart") }]);
    }),
  ),
);

it.effect.each(["submits a password", "publishes a PDF"] as const)(
  "never %s without a host receipt",
  (what) =>
    withServices((settled) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const stateDir = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(stateDir, "papers"));
        yield* fs.writeFileString(
          path.join(stateDir, "papers", "receipts"),
          "cannot create a directory here",
        );
        const submit = vi.fn();
        fetched.started = submit;
        const doi = what === "submits a password" ? "10.1/no-checkpoint" : "10.1/preprint";
        yield* requestPapers(root, [{ doi }], agent).pipe(
          Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
        );
        yield* settled(root);
        expect(submit).not.toHaveBeenCalled();
        expect(yield* listPapers(root)).toMatchObject([
          {
            state: "no-access",
            message:
              what === "submits a password"
                ? "Stopped before submission"
                : expect.stringContaining("progress"),
          },
        ]);
        if (what === "publishes a PDF")
          expect(yield* fs.readDirectory(path.join(root, "papers"))).toEqual([]);
      }),
    ),
);

it.effect(
  "a recovered self-chat paper waits for the original account and store before opening",
  () =>
    withServices((settled) =>
      Effect.gen(function* () {
        const registry = (yield* (yield* AccountsService).signInAttempts).privateSignIns;
        const job = { ...runOf("self"), storeId: "original", self: "synthetic-owner" };
        registry.jobs([job]);
        const requester = { ...asRun("self"), selfJob: registry.jobTag(job)! };
        const root = yield* restarted({
          items: [{ itemId: "one", doi: "10.1/wait-for-account", state: "waiting" }],
          requesters: { one: requester },
        });
        registry.jobs([{ ...job, storeId: "replacement" }]);
        fetched.calls.length = 0;
        yield* resumePapers(root, user);
        yield* TestClock.adjust("30 seconds");
        expect(fetched.calls).toEqual([]);
        registry.jobs([job]);
        yield* TestClock.adjust("1 minute");
        yield* settled(root);
        expect(fetched.calls).toEqual([{ doi: "10.1/wait-for-account", requester }]);
      }),
    ),
);

it.effect("an edited, foreign or unrecorded queue cannot start an unattended sign-in", () =>
  withServices(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      fetched.calls.length = 0;
      for (const how of ["changed", "foreign", "copied"]) {
        const root = yield* restarted({
          items: [{ itemId: "one", doi: "10.1/restart", state: "waiting" }],
          requesters: { one: asRun("proof") },
        });
        const file = yield* queueFile(root);
        const text = yield* fs.readFileString(file);
        expect(yield* recordedQueue(root, text)).toBe(true);
        if (how === "changed")
          yield* fs.writeFileString(file, text.replace("10.1/restart", "10.1/changed"));
        const resume = resumePapers(
          root,
          how === "foreign" ? { ...user, environmentId: EnvironmentId.make("different") } : user,
        );
        const restored = yield* how === "copied"
          ? resume.pipe(
              Effect.provideService(ServerConfig, {
                stateDir: yield* fs.makeTempDirectoryScoped(),
              } as ServerConfig["Service"]),
            )
          : resume;
        expect(restored).toMatchObject([
          { state: "no-access", message: expect.stringContaining("again") },
        ]);
      }
      expect(fetched.calls).toEqual([]);
    }),
  ),
);

it.effect("reports a run's papers by exact thread and run, never naming them", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-" });
      const asked = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-state-" });
      const run = runOf("status");
      yield* requestPapers(
        root,
        [{ doi: "10.1/status-preprint" }, { doi: "10.1/status-missing" }],
        asRun("status"),
      ).pipe(Effect.provideService(ServerConfig, { stateDir: asked } as ServerConfig["Service"]));
      yield* settled(root);
      // The server notes where the run asked, for after a restart.
      expect(JSON.parse(yield* fs.readFileString(path.join(asked, "papers", "runs.json")))).toEqual(
        [{ ...run, root }],
      );
      const status = yield* paperJobStatus(run);
      expect(status).toMatchObject({
        state: "issue",
        papers: 2,
        saved: 1,
        unreached: 1,
        waiting: 0,
        needsYou: 0,
        needs: [],
      });
      expect(JSON.stringify(status)).not.toMatch(/status-|preprint|doi|papers\/|\.pdf/iu);
      expect(yield* paperJobStatus({ ...run, runId: RunId.make("run-other") })).toMatchObject({
        state: "unknown",
        papers: 0,
      });
      expect(
        yield* paperJobStatus({ ...run, threadId: ThreadId.make("thread-other") }),
      ).toMatchObject({ state: "unknown" });
      // Settled, so it answers at once, with the same key: one continuation for it.
      expect((yield* waitForPaperJob(run, "1 second")).key).toBe(status.key);

      // A restarted server finds a run from its own state, and reads the project without writing.
      const stored = yield* readQueue(root);
      const restored = runOf("restored");
      const fresh = yield* restarted({
        ...stored,
        runs: Object.fromEntries(Object.keys(stored.runs).map((itemId) => [itemId, [restored]])),
      });
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-papers-state-" });
      yield* fs.makeDirectory(path.join(stateDir, "papers"));
      yield* fs.writeFileString(
        path.join(stateDir, "papers", "runs.json"),
        JSON.stringify([{ ...restored, root: fresh }]),
      );
      const before = yield* fs.readFileString(yield* queueFile(fresh));
      yield* recordQueue(fresh, before).pipe(
        Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
      );
      const after = yield* paperJobStatus(restored).pipe(
        Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]),
      );
      expect(after).toMatchObject({
        state: "issue",
        saved: 1,
        unreached: 1,
        savedKey: status.savedKey,
      });
      expect(yield* fs.readFileString(yield* queueFile(fresh))).toBe(before);
    }),
  ),
);

it.effect(
  "an agent can use a later save while a previous sign-in stays in flight exactly once",
  () =>
    withServices((settled, nextSummary) =>
      Effect.gen(function* () {
        const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
          prefix: "scient-papers-",
        });
        const slow = Promise.withResolvers<void>();
        const started = Promise.withResolvers<void>();
        fetched.slow = slow.promise;
        fetched.started = started.resolve;
        fetched.calls.length = 0;
        const requester = asRun("partial");
        const run = runOf("partial");
        const [first] = yield* requestPapers(root, [{ doi: "10.1/signs-in" }], requester);
        yield* Effect.promise(() => started.promise);
        const before = yield* paperJobStatus(run);
        expect(yield* waitForPaper(root, first!.itemId, "5 seconds", true)).toBeUndefined();
        yield* requestPapers(root, [{ doi: "10.1/signs-in" }, { doi: "10.1/preprint" }], requester);
        const partial = yield* nextSummary.pipe(
          Effect.repeat({ until: (summary) => summary.saved === 1 }),
        );
        expect(partial.waiting).toBe(1);
        const during = yield* paperJobStatus(run);
        expect(during).toMatchObject({ state: "working", saved: 1, waiting: 1 });
        expect(during.savedKey).not.toBe(before.savedKey);
        expect(
          (yield* listPapers(root)).find((item) => item.state === "saved")?.path,
        ).toBeDefined();
        slow.resolve();
        yield* settled(root);
        const after = yield* paperJobStatus(run);
        expect(after).toMatchObject({ state: "needs-you", saved: 1, savedKey: during.savedKey });
        expect(after.key).not.toBe(during.key);
        expect(fetched.calls.map(({ doi }) => doi)).toEqual(["10.1/signs-in", "10.1/preprint"]);
      }),
    ),
);

it.effect("a Retry after an outage gets the same waits for the browser as the first try", () =>
  withServices((settled) =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "scient-papers-",
      });
      const tried = yield* Queue.unbounded<void>();
      fetched.started = () => void Queue.offerUnsafe(tried, undefined);
      /** Five tries a minute apart, after which the paper stops waiting. */
      const outage = Effect.gen(function* () {
        for (let gap = 0; gap < 4; gap += 1) {
          yield* Queue.take(tried);
          yield* TestClock.adjust("1 minute");
        }
        yield* Queue.take(tried);
        yield* settled(root);
      });
      yield* requestPapers(root, [{ doi: "10.1/browser-down" }], user);
      yield* outage;
      expect(yield* listPapers(root)).toMatchObject([{ state: "no-access" }]);
      // regression: the first outage's count stayed, so a Retry had one try and no waits.
      yield* continuePapers(root, user, { unreached: "retry" });
      yield* outage;
      // A sign-in had started before the connection went: the next tries only look.
      fetched.passive.length = 0;
      yield* requestPapers(root, [{ doi: "10.1/signs-in-then-browser-down" }], user);
      yield* outage;
      expect(fetched.passive).toEqual([false, true, true, true, true]);
    }),
  ),
);
