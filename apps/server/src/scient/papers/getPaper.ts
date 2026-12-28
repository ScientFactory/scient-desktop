import { nestedStorage, scientProjectRootFor } from "@scientfactory/scient-sources/project-files";
import {
  AccountsError,
  type AccountPaperForSourceInput,
  type AccountId,
  type PaperAsked,
  type PaperItemState,
  type PaperQueueContinueInput,
} from "@t3tools/contracts/scient/accounts";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { consumeAgentWorkspace } from "../operations/AgentWorkspaceScope.ts";
import { readScientSourceRecord } from "@scientfactory/scient-sources/store";
import { resolveLibrarySourceId } from "../sources/LibraryProjectSources.ts";
import { resolveScientLibraryStoreAt } from "../sources/SourcesBackend.ts";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { authorizationDecision } from "../accounts/AccountDecisions.ts";
import { AccountsService, type AccountSessionScope } from "../accounts/AccountsService.ts";
import { authorize } from "../accounts/agent/accountUse.ts";
import { authorizePreviewProfile } from "../accounts/agent/previewProfileAccess.ts";
import { accountSessionScope } from "../accounts/agent/scope.ts";
import { clearHolds } from "./paperAttempt.ts";
import { ownsPublisherTab } from "./paperFetch.ts";
import { universitiesOf, universityDetails } from "@t3tools/shared/scientPaperLinks";
import {
  continuePapers,
  listPapers,
  paperQueueRunning,
  requestPapers,
  resumePapers,
  showUnfinishedPapers,
  waitForPaper,
  waitingPaperRoots,
  type PaperRequester,
} from "./paperQueue.ts";

/** Return quick saves inline. The queue owns slower downloads, even after the tool returns. */
const AGENT_WAIT = "5 seconds";

const unavailable = (message: string) => new AccountsError({ reason: "unavailable", message });

/**
 * Who an agent's request is: its conversation, and whether that may use the browser. Asked while
 * the agent waits, a university on Ask shows the user its card; each attempt decides again.
 */
const agentRequester = Effect.fn("Papers.agentRequester")(function* () {
  const scope: AccountSessionScope = yield* accountSessionScope();
  const invocation = yield* AgentInvocationContext;
  const accounts = yield* AccountsService;
  const broker = yield* PreviewAutomationBroker;
  const selfJob = scope.runId
    ? (yield* accounts.signInAttempts).privateSignIns.jobTag(scope)
    : undefined;
  const session = yield* accounts.forSession(scope);
  const allowed = session.accounts.filter(
    (account) =>
      authorizationDecision(session.agentAccess, account.controls, scope).decision !== "denied",
  );
  const browserStatus =
    session.agentAccess && invocation.capabilities.has("preview")
      ? yield* broker
          .invoke<PreviewAutomationStatus>({ scope: invocation, operation: "status", input: {} })
          .pipe(Effect.option)
      : Option.none<PreviewAutomationStatus>();
  /** Reaching a page follows the browser profile; signing in follows the account. */
  const mayBrowse = (profileId: string | undefined) =>
    Option.isSome(browserStatus)
      ? authorizePreviewProfile(scope, browserStatus.value, {
          url: "https://doi.org/",
          reuseExistingTab: false,
          open: false,
          ...(profileId === undefined ? {} : { profileId }),
        }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      : Effect.succeed(false);
  const universities = yield* Effect.filter(universitiesOf(allowed), (account) =>
    mayBrowse(universityDetails(account.details)?.profileId ?? DEFAULT_BROWSER_PROFILE_ID).pipe(
      Effect.flatMap((allowedHere) =>
        allowedHere
          ? authorize(scope, { type: "account", accountId: account.accountId }, "sign-in").pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            )
          : Effect.succeed(false),
      ),
    ),
  );
  return {
    environmentId: invocation.environmentId,
    threadId: scope.threadId,
    ...(scope.projectId === undefined ? {} : { projectId: scope.projectId }),
    ...(scope.scheduledTaskId === undefined ? {} : { scheduledTaskId: scope.scheduledTaskId }),
    ...(scope.runId === undefined ? {} : { runId: scope.runId }),
    ...(selfJob ? { selfJob } : {}),
    browser: universities.length > 0 || (yield* mayBrowse(undefined)),
  } satisfies PaperRequester;
});

const agentRoot = consumeAgentWorkspace().pipe(
  Effect.map((workspace) => workspace.binding.canonicalRoot),
  Effect.mapError((error) => unavailable(error.message)),
);

interface AgentPaperAsked {
  readonly libraryId?: string | undefined;
  readonly doi?: string | undefined;
  readonly url?: string | undefined;
  readonly addToLibrary?: boolean | undefined;
  readonly sourceId?: string | undefined;
}

const NO_LIBRARY_ACCESS =
  "This conversation may save PDFs in papers/ but cannot change the Library.";

/** An agent's paper as the queue takes it: Library work needs the Sources write grant. */
export const askedForLibrary = Effect.fn("Papers.askedForLibrary")(function* (
  root: string,
  input: AgentPaperAsked,
) {
  const { addToLibrary, sourceId, libraryId, ...paper } = input;
  if (addToLibrary === false) return { asked: paper };
  const invocation = yield* AgentInvocationContext;
  if (!invocation.capabilities.has("sources:write"))
    return { asked: paper, note: NO_LIBRARY_ACCESS };
  if (libraryId && libraryId !== ".") {
    if (sourceId)
      return {
        missing:
          "To attach to a named source, omit libraryId. File it separately with scient_sources_organize.",
      };
    yield* Effect.tryPromise({
      try: () => scientProjectRootFor(nestedStorage(root, libraryId)),
      catch: () => unavailable("Choose an existing sublibrary."),
    });
    return { asked: { ...paper, libraryId, library: true } };
  }
  if (sourceId === undefined) return { asked: { ...paper, library: true } };
  // Library mode: a library ID, or this project's source ID resolved to its library record.
  const library = yield* resolveScientLibraryStoreAt(root, "write").pipe(
    Effect.mapError((error) =>
      unavailable(
        error._tag === "ScientLibraryMoveBusyError"
          ? error.message
          : "The Library could not be read.",
      ),
    ),
  );
  const record = yield* Effect.tryPromise({
    try: async () => {
      if (!library) return readScientSourceRecord(root, sourceId);
      const libraryId = await resolveLibrarySourceId(library, sourceId);
      return libraryId ? readScientSourceRecord(library.store, libraryId) : null;
    },
    catch: () => unavailable("The Library could not be read."),
  });
  return record
    ? {
        asked: {
          ...paper,
          source: { sourceId: record.sourceId, expectedRevision: record.revision },
        },
      }
    : { missing: `There is no source ${sourceId} in this project's Library.` };
});

/** One paper, waited for: it goes through the same queue as a list of them. */
export const getPaper = Effect.fn("Papers.get")(function* (input: AgentPaperAsked) {
  if (!input.doi && !input.url)
    return {
      status: "not-found" as const,
      message: "Pass the paper's DOI or a link to it; find the DOI with a web search if needed.",
    };
  const root = yield* agentRoot;
  const request = yield* askedForLibrary(root, input);
  if ("missing" in request) return { status: "not-found" as const, message: request.missing };
  const [item] = yield* requestPapers(root, [request.asked], yield* agentRequester());
  if (!item) return yield* unavailable("The paper could not be queued.");
  const done = yield* waitForPaper(root, item.itemId, AGENT_WAIT, true);
  if (done?.state === "saved" && done.path && done.route) {
    const message = request.note ?? done.message;
    return {
      status: "saved" as const,
      path: done.path,
      route: done.route,
      published: done.published ?? true,
      ...(done.version ? { version: done.version } : {}),
      ...(done.title ? { title: done.title } : {}),
      ...(done.doi ? { doi: done.doi } : {}),
      ...(done.sourceId ? { sourceId: done.sourceId } : {}),
      ...(done.through ? { through: done.through } : {}),
      ...(message ? { message } : {}),
    };
  }
  return {
    status: done?.state === "saved" || !done ? ("waiting" as const) : done.state,
    message:
      done?.message ??
      "Still queued. Work on saved papers and other tasks now. Check scient_papers_status later without resubmitting.",
  };
}, Effect.provide(FetchHttpClient.layer));

export const queuePapers = Effect.fn("Papers.queue")(function* (input: {
  readonly papers: ReadonlyArray<AgentPaperAsked>;
}) {
  const root = yield* agentRoot;
  const requests = yield* Effect.forEach(input.papers, (paper) => askedForLibrary(root, paper));
  const asked = requests.flatMap((request) => ("asked" in request ? [request.asked] : []));
  const notes = [
    ...new Set(
      requests.flatMap((request) =>
        "missing" in request ? [request.missing] : request.note ? [request.note] : [],
      ),
    ),
  ];
  const items = asked.length > 0 ? yield* requestPapers(root, asked, yield* agentRequester()) : [];
  return { queued: items.length, ...(notes.length > 0 ? { message: notes.join(" ") } : {}) };
}, Effect.provide(FetchHttpClient.layer));

export const paperStatus = Effect.fn("Papers.status")(function* (input: {
  readonly state?: PaperItemState | undefined;
  readonly offset?: number | undefined;
}) {
  const root = yield* agentRoot;
  const items = yield* listPapers(root);
  // A restart interrupted this list and nobody has opened Sources since.
  if (items.some((item) => item.state === "waiting") && !paperQueueRunning(root))
    yield* resumePapers(root, yield* agentRequester());
  const count = (state: PaperItemState) => items.filter((item) => item.state === state).length;
  const offset = input.offset ?? 0;
  const chosen = input.state ? items.filter((item) => item.state === input.state) : items;
  return {
    waiting: count("waiting"),
    saved: count("saved"),
    needsYou: count("needs-you"),
    notFound: count("not-found"),
    noAccess: count("no-access"),
    items: chosen.slice(offset, offset + 100).map(({ itemId: _, source: __, ...item }) => item),
    ...(chosen.length > offset + 100 ? { nextOffset: offset + 100 } : {}),
  };
}, Effect.provide(FetchHttpClient.layer));

/** The user's own request: no conversation, so every saved sign-in; Off governs agents. */
const userRequester = (environmentId: EnvironmentId): PaperRequester => ({
  environmentId,
  browser: true,
});

/** The user's Get PDF on a source: the same queue, saved and attached to the source. */
export const getPaperForSource = Effect.fn("Papers.getForSource")(function* (
  input: AccountPaperForSourceInput,
  environmentId: EnvironmentId,
) {
  const { root, sourceId, expectedRevision, doi, url } = input;
  const asked = {
    ...(doi ? { doi } : {}),
    ...(url ? { url } : {}),
    source: { sourceId, expectedRevision },
  };
  const [item] = yield* requestPapers(root, [asked], userRequester(environmentId));
  if (!item) return yield* unavailable("The paper could not be queued.");
  const done = yield* waitForPaper(root, item.itemId, "150 seconds");
  if (done?.state === "saved" && done.sourceId === undefined)
    return {
      status: "needs-you" as const,
      message:
        done.message ?? "The PDF was saved to the project. Attach it to this source from there.",
    };
  if (done?.state === "saved")
    return {
      status: "attached" as const,
      published: done.published ?? true,
      ...(done.through ? { through: done.through } : {}),
      ...(done.route === "university" || done.route === "library" ? { route: done.route } : {}),
    };
  const need = done?.needed;
  if (
    done?.state === "needs-you" &&
    need?.kind === "check" &&
    need.tabId &&
    need.site &&
    need.profileId &&
    ownsPublisherTab(need.tabId, environmentId, need.profileId, need.kind, need.openUrl)
  ) {
    const { tabId, site, profileId, kind } = need;
    yield* continuePapers(root, userRequester(environmentId), {
      publisher: { kind, tabId, site, profileId },
    });
    return {
      status: "needs-you" as const,
      message: `${site} requires verification. The download resumes automatically afterward.`,
      publisherTab: { tabId, site },
    };
  }
  if (done?.state === "needs-you" && need) {
    const site = need.site ?? "the publisher";
    const messages = {
      check: `Verify on ${site} in Library Activity to resume the download.`,
      terms: `Review the terms from ${site} in Library Activity.`,
      "sign-in": `Sign in to ${need.site ?? "your university"} to resume the download.`,
      university: "Connect your university to check for access.",
      access: "Review account access in Library Activity.",
    };
    return { status: "needs-you" as const, message: messages[need.kind] };
  }
  return {
    status: done?.state ?? ("waiting" as const),
    message: done?.message ?? "Still fetching. It will appear on the source when it arrives.",
  };
}, Effect.provide(FetchHttpClient.layer));

export const requestPapersAsUser = (
  input: { readonly root: string; readonly papers: ReadonlyArray<PaperAsked> },
  environmentId: EnvironmentId,
) =>
  requestPapers(input.root, input.papers, userRequester(environmentId)).pipe(
    Effect.as({}),
    Effect.provide(FetchHttpClient.layer),
  );

export const listPapersAsUser = (root: string, environmentId: EnvironmentId) =>
  resumePapers(root, userRequester(environmentId)).pipe(Effect.provide(FetchHttpClient.layer));

export const continuePapersAsUser = (
  input: PaperQueueContinueInput,
  environmentId: EnvironmentId,
) =>
  continuePapers(input.root, userRequester(environmentId), input).pipe(
    Effect.map((tabId) => (tabId ? { tabId } : {})),
    Effect.provide(FetchHttpClient.layer),
  );

/** A verified sign-in releases that login and, for a university, new connection requests. */
export const continueWaitingPapers = Effect.fn("Papers.continueWaiting")(
  function* (environmentId: EnvironmentId, restored: AccountId | readonly AccountId[]) {
    const ids = new Set(typeof restored === "string" ? [restored] : restored);
    if (!ids.size) return;
    const { accounts } = yield* (yield* AccountsService).snapshot;
    const rows = accounts.filter(
      (row) => ids.has(row.accountId) && row.signIn?.state === "signed-in",
    );
    if (!rows.length) return;
    for (const row of rows) clearHolds(row.accountId);
    const signedIn = rows.map(({ accountId, details }) => ({
      accountId,
      profileId:
        (details.kind === "website" ? details.profileId : undefined) ?? DEFAULT_BROWSER_PROFILE_ID,
    }));
    const university = rows.some((row) => Boolean(universityDetails(row.details)));
    yield* waitingPaperRoots().pipe(
      Effect.flatMap((roots) =>
        Effect.forEach(
          roots,
          (root) =>
            continuePapers(root, userRequester(environmentId), {
              signedIn,
              connectedUniversity: university,
            }),
          { discard: true },
        ),
      ),
    );
  },
  (effect) => Effect.ignore(effect),
  Effect.provide(FetchHttpClient.layer),
);

/**
 * After a restart, what every project's papers wait for shows again, and interrupted ones go on.
 * The user's requester names the environment only: each paper runs as whoever asked for it.
 */
export const showPapersAfterRestart = (environmentId: EnvironmentId) =>
  showUnfinishedPapers(userRequester(environmentId)).pipe(
    Effect.ignore,
    Effect.provide(FetchHttpClient.layer),
  );
