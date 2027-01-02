import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import {
  AccountsError,
  type AccountId,
  type AccountSummary,
  type AutomaticSignInBlock,
} from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { openAthensProxiedSite, universityDetails } from "@t3tools/shared/scientPaperLinks";
import type { AccountsService } from "../accounts/AccountsService.ts";
import { isUniversityPage } from "../accounts/signInTabs.ts";
import { guardedSignIn, type SignInCaller } from "../accounts/agent/guardedSignIn.ts";
import { persistentOpen } from "../accounts/agent/persistentOpen.ts";
import { BrowserTabNotes, type BrowserBlock } from "../../telemetry/BrowserTabNotes.ts";
import type { pdfVerdict } from "./pdfCheck.ts";
import { isPdf } from "./paperLookup.ts";
import { PaperPage, pageState, paperPageScript, pdfAddressFor } from "./paperPage.ts";

const MAX_STEPS = 6;
const DOWNLOAD_WAIT_MS = 60_000;
/** A file link either starts its download within this, or was a page after all. */
const NAVIGATED_DOWNLOAD_WAIT_MS = 15_000;
/** Files one address sends together finish apart: this long after one that isn't the paper. */
const OTHER_FILES_WAIT_MS = 3_000;
/** A bot check that passes by itself takes seconds; one still up after this wants a person. */
const BOT_CHECK_WAIT_MS = 20_000;
const SETTLE_MS = 2_000;

/** The connection ended before the page did, which says nothing about the paper. */
const UNREACHED = "The page could not be opened. Try again later.";

const decodePage = Schema.decodeUnknownOption(PaperPage);
/** The page checks that stop a paper, as browser analytics names them per site. */
const STOP_BLOCKS: Partial<
  Record<Extract<FetchResult, { reason: unknown }>["reason"], BrowserBlock>
> = {
  "sign-in": "sign_in",
  "bot-check": "bot_check",
  paywall: "paywall",
  terms: "terms",
  institution: "institution",
  refused: "refused",
};

// A batch can span hundreds of publishers. Keep a bounded number of idle pages.
const MAX_IDLE_PUBLISHER_TABS = 6;
const publisherTabs = new Map<
  PreviewTabId,
  {
    environmentId: EnvironmentId;
    profileId: string;
    kind: "terms" | "check";
    route: string;
    origin: string;
    scienceDirectPii: string | undefined;
    observed: boolean;
    close: Effect.Effect<void>;
  }
>();

/** A persisted queue cannot grant control over an unrelated browser tab. */
export function ownsPublisherTab(
  tabId: PreviewTabId,
  environmentId: EnvironmentId,
  profileId: string,
  kind: "terms" | "check" = "terms",
  route?: string,
) {
  const owner = publisherTabs.get(tabId);
  return (
    owner?.environmentId === environmentId &&
    owner.profileId === profileId &&
    owner.kind === kind &&
    (route === undefined || route === owner.route)
  );
}

/** Inspect only a server-owned publisher tab. A disappearing challenge alone proves nothing. */
export const publisherProgress = Effect.fn("Papers.publisherProgress")(function* (
  scope: AgentInvocationContext["Service"],
  tabId: PreviewTabId,
  site: string,
) {
  const owner = publisherTabs.get(tabId);
  if (!owner || owner.environmentId !== scope.environmentId) return "gone" as const;
  owner.observed = true;
  const broker = yield* PreviewAutomationBroker;
  const target = { scope, tabId, updateCurrentTab: false };
  const status = yield* broker
    .invoke<PreviewAutomationStatus>({ ...target, operation: "status", input: {} })
    .pipe(Effect.option);
  if (Option.isNone(status)) return "unavailable" as const;
  const tab = status.value.tabs?.find((row) => row.tabId === tabId);
  if (!tab || tab.profileId !== owner.profileId || status.value.tabId !== tabId)
    return "gone" as const;
  if (status.value.loading || status.value.loadError) return "waiting" as const;
  const page = yield* broker
    .invoke<unknown>({ ...target, operation: "evaluate", input: { expression: paperPageScript } })
    .pipe(
      Effect.map(decodePage),
      Effect.orElseSucceed(() => Option.none<PaperPage>()),
    );
  if (Option.isNone(page)) return "waiting" as const;
  const url = URL.parse(page.value.url);
  if (!url || url.protocol !== "https:") return "waiting" as const;
  const state = pageState(page.value).state;
  if (state === "bot-check" || state === "terms") return "waiting" as const;
  // ScienceDirect can finish a check directly in its PDF viewer on a separate file host.
  if (url.origin === "https://pdf.sciencedirectassets.com" && owner.scienceDirectPii) {
    return state === "pdf" && url.pathname.endsWith(`/1-s2.0-${owner.scienceDirectPii}/main.pdf`)
      ? ("ready" as const)
      : ("waiting" as const);
  }
  const publisher = url.hostname === site || url.hostname.endsWith("." + site);
  // An institutional prompt is progress too. A blank page or unrelated navigation isn't.
  const route = URL.parse(owner.route);
  const returnedToArticle =
    route &&
    url.origin === route.origin &&
    url.pathname === route.pathname &&
    url.pathname !== "/" &&
    page.value.title.trim().length > 0 &&
    page.value.status >= 200 &&
    page.value.status < 300;
  const article =
    state === "pdf" ||
    state === "pdf-link" ||
    state === "paywall" ||
    state === "institution" ||
    state === "sign-in" ||
    (state === "unclear" && returnedToArticle);
  return article && (publisher || url.origin === owner.origin || url.origin === route?.origin)
    ? ("ready" as const)
    : ("waiting" as const);
});

export const forgetPublisherTab = (id: PreviewTabId) => publisherTabs.delete(id);

/**
 * Fetches inside the page, so the site's own session applies, and saves the result as a download.
 * It answers at once: a browser call can't outlast a slow download, so the outcome is read later.
 */
const downloadScript = (url: string) => `(() => {
  window.__scientPaper = "working";
  (async () => {
    const response = await fetch(${JSON.stringify(url)}, {
      credentials: "include",
      signal: AbortSignal.timeout(${DOWNLOAD_WAIT_MS}),
    });
    const blob = await response.blob();
    const head = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
    if (String.fromCharCode(...head) !== "%PDF-") throw new Error("not a PDF");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "paper.pdf";
    document.documentElement.append(link);
    link.click();
    link.remove();
    window.__scientPaper = link.href;
  })().catch(() => { window.__scientPaper = "failed"; });
  return true;
})()`;

export type FetchResult =
  | { readonly status: "saved"; readonly bytes: Uint8Array }
  | {
      readonly status: "needs-sign-in" | "blocked" | "no-access";
      /** Why, so the next route or a person can act on it. */
      readonly reason:
        | "sign-in"
        | "bot-check"
        | "terms"
        | "refused"
        | "paywall"
        | "institution"
        | "preview"
        | "unavailable"
        | "not-a-paper"
        | "timed-out"
        | "unclear";
      readonly message: string;
      readonly openUrl: string;
      /** The profile the page opened in, where a sign-in has to happen. */
      readonly profileId: string;
      readonly tabId?: PreviewTabId;
      /** The journal's "Access through your institution" button, when it showed one. */
      readonly institutionUrl?: string;
      /** The saved sign-in that didn't sign in here, for the person to sign in to. */
      readonly signInAccountId?: AccountId;
      readonly universityPrompt?: AccountId;
      /** The login was identified but automatic sign-in stopped before a new session check. */
      readonly signInBlock?: AutomaticSignInBlock;
    };

export interface PageRequest {
  readonly url: string;
  /** The profile it opens in, decided and allowed by the caller. */
  readonly profileId: string;
  readonly termsTabId?: PreviewTabId;
  /** Who the sign-in on a page that asks for one is for. */
  readonly caller: Extract<SignInCaller, { kind: "paper" }>;
  readonly university?: AccountSummary;
  /** A recovered attempt or verified retry can recognize a login but must never submit one. */
  readonly passive?: boolean;
  readonly admitSignIn?: Effect.Effect<boolean, AccountsError, AccountsService>;
  /** Runs once a sign-in is admitted, just before Scient starts it. */
  readonly beforeSignIn?: Effect.Effect<void, AccountsError>;
  /** After a handoff, reacquire the publisher and recheck authority before touching the page. */
  readonly afterSignIn?: Effect.Effect<boolean, AccountsError, AccountsService>;
  /** What a file is; `amongOthers` when it isn't the only one, so its own text has to name it. */
  readonly accept: (
    bytes: Uint8Array,
    amongOthers: boolean,
  ) => Effect.Effect<ReturnType<typeof pdfVerdict>>;
}

/** The profile a page opens in when no university names one: the browser's default. */
export const defaultPaperProfile = Effect.gen(function* () {
  const invocation = yield* AgentInvocationContext;
  const broker = yield* PreviewAutomationBroker;
  const status = yield* broker
    .invoke<PreviewAutomationStatus>({
      scope: invocation,
      operation: "status",
      input: {},
      updateCurrentTab: false,
    })
    .pipe(Effect.option);
  return Option.match(status, {
    onNone: () => DEFAULT_BROWSER_PROFILE_ID,
    onSome: ({ defaultProfileId }) => defaultProfileId ?? DEFAULT_BROWSER_PROFILE_ID,
  });
});

/**
 * Opens a page in a hidden tab and follows it to the PDF. It tries the PDF first and reads the
 * page only to say why that failed, because a page's words describe the paper, not this reader's
 * access: publishers that show "Purchase access" still hand a recognised university the PDF.
 */
export const fetchFromPage = Effect.fn("Papers.fetchFromPage")(function* (request: PageRequest) {
  const { url, caller, accept } = request;
  const invocation = yield* AgentInvocationContext;
  const broker = yield* PreviewAutomationBroker;
  const fs = yield* FileSystem.FileSystem;
  const tabNotes = yield* BrowserTabNotes;
  const { profileId } = request;
  const persistent = yield* persistentOpen(caller.scope, profileId);
  const invoke = <A>(
    operation: Parameters<typeof broker.invoke>[0]["operation"],
    input: object,
    tabId?: PreviewTabId,
  ) =>
    broker
      .invoke<A>({
        scope: invocation,
        operation,
        input: { ...input, ...persistent },
        updateCurrentTab: false,
        ...(tabId === undefined ? {} : { tabId }),
      })
      .pipe(
        Effect.mapError(
          () =>
            new AccountsError({ reason: "unavailable", message: "The page could not be opened." }),
        ),
      );
  const heldTermsTab =
    request.termsTabId && ownsPublisherTab(request.termsTabId, invocation.environmentId, profileId)
      ? yield* invoke<unknown>(
          "evaluate",
          { expression: paperPageScript },
          request.termsTabId,
        ).pipe(
          Effect.map(decodePage),
          Effect.map((page) =>
            Option.isSome(page) && page.value.terms ? request.termsTabId : undefined,
          ),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
  const open = { url, reuseExistingTab: false, open: false };
  const opened = yield* invoke<PreviewAutomationStatus>("open", {
    ...open,
    profileId,
  });
  const tab = opened.tabId;
  if (!tab) return yield* new AccountsError({ reason: "unavailable", message: "No browser tab." });
  const known = new Set<string>();
  tabNotes.note({ type: "opened-for", tabId: tab, feature: "papers" });

  const stopped = (
    outcome: "needs-sign-in" | "blocked" | "no-access",
    reason: Extract<FetchResult, { reason: unknown }>["reason"],
    message: string,
    openUrl = url,
  ): FetchResult => ({
    status: outcome,
    reason,
    message,
    openUrl,
    profileId,
  });
  const read = invoke<unknown>("evaluate", { expression: paperPageScript }, tab).pipe(
    Effect.map(decodePage),
  );
  /** The page once any bot check has passed by itself, or the page still showing it. */
  const afterBotCheck = Effect.gen(function* () {
    const ends = (yield* Clock.currentTimeMillis) + BOT_CHECK_WAIT_MS;
    while (true) {
      const looked = yield* read;
      if (Option.isNone(looked)) return undefined;
      const now = yield* Clock.currentTimeMillis;
      if (pageState(looked.value).state !== "bot-check" || now >= ends) return looked.value;
      yield* Effect.sleep("2 seconds");
    }
  });
  let preview = false;
  /**
   * The paper's bytes, among the files the tab receives within `waitMs`. Several can come at once,
   * such as a supplement beside the article. Two different ones that both pass are nobody's guess:
   * neither is taken.
   */
  const arrived = Effect.fn("Papers.fetchFromPage.arrived")(function* (
    waitMs: number,
    from: {
      /** The page is copying the PDF itself, and says how that goes. */
      readonly copying?: true;
      /** The address of a file known to be on its way. */
      readonly pending?: string | undefined;
    } = {},
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + waitMs;
    let landed = 0;
    let candidate: Uint8Array | undefined;
    let othersUntil = deadline;
    while ((yield* Clock.currentTimeMillis) < deadline) {
      const { downloads = [], downloadsPending } = yield* invoke<PreviewAutomationStatus>(
        "status",
        {},
        tab,
      );
      const fresh = downloads.filter((item) => !known.has(item.path));
      landed += fresh.length;
      // Read only for the page's own copy: a later download leaves the page, and its old answer.
      const copy = from.copying
        ? yield* invoke<unknown>("evaluate", { expression: "window.__scientPaper" }, tab).pipe(
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
      // Clicking a blob link precedes the browser's download event. Only the
      // matching file confirms the copy, even when no transfer is visible yet.
      const blob = typeof copy === "string" && copy.startsWith("blob:") ? copy : undefined;
      const missing =
        from.pending !== undefined && !downloads.some(({ url }) => url === from.pending);
      const coming =
        copy === "working" ||
        (blob !== undefined && !downloads.some(({ url }) => url === blob)) ||
        (missing && downloadsPending !== false);
      for (const { path } of fresh) {
        known.add(path);
        const bytes = yield* fs.readFile(path).pipe(Effect.orElseSucceed(() => undefined));
        if (!bytes || !isPdf(bytes)) continue;
        const verdict = yield* accept(bytes, landed > 1 || coming || missing);
        if (verdict === "preview") preview = true;
        if (verdict !== "the-paper") continue;
        if (candidate && Buffer.compare(candidate, bytes) !== 0) return undefined;
        candidate = bytes;
      }
      // A correction can name the same article and arrive before the requested PDF.
      // Compare across polls while that download is outstanding, keeping just one copy.
      if (candidate && !coming) return candidate;
      if (copy === "failed") return undefined;
      const now = yield* Clock.currentTimeMillis;
      if (fresh.length > 0) othersUntil = now + OTHER_FILES_WAIT_MS;
      if (!coming && now >= othersUntil) return undefined;
      yield* Effect.sleep("1 second");
    }
    return undefined;
  });
  const copyInPage = Effect.fn("Papers.fetchFromPage.copy")(function* (address: string) {
    const started = yield* invoke<unknown>(
      "evaluate",
      { expression: downloadScript(address) },
      tab,
    );
    return started === true ? yield* arrived(DOWNLOAD_WAIT_MS, { copying: true }) : undefined;
  });
  /** Same site: fetched in the page. Elsewhere, or if that fails: opened as a page of its own. */
  const tryAddress = Effect.fn("Papers.fetchFromPage.tryAddress")(function* (
    address: string,
    pageUrl: string,
  ) {
    if (URL.canParse(pageUrl) && new URL(address).origin === new URL(pageUrl).origin) {
      const bytes = yield* copyInPage(address).pipe(Effect.orElseSucceed(() => undefined));
      if (bytes) return bytes;
    }
    yield* invoke("navigate", { url: address }, tab).pipe(Effect.ignore);
    return yield* arrived(NAVIGATED_DOWNLOAD_WAIT_MS);
  });

  let kept = false;
  const retain = (kind: "terms" | "check", address: string) => {
    kept = true;
    const source = URL.parse(address);
    publisherTabs.set(tab, {
      environmentId: invocation.environmentId,
      profileId,
      kind,
      route: url,
      observed: false,
      close: invoke("close", {}, tab).pipe(Effect.ignore),
      origin: source?.origin ?? "",
      scienceDirectPii:
        source &&
        (source.origin === "https://www.sciencedirect.com" ||
          source.origin === "https://sciencedirect.com")
          ? source.pathname.match(/^\/science\/article\/(?:abs\/)?pii\/([a-z0-9]+)(?:\/|$)/iu)?.[1]
          : undefined,
    });
  };
  const run = Effect.gen(function* () {
    // The tab is new, so a file it already has is what this address sent instead of a page.
    if (opened.download?.state === "downloading" || opened.downloads?.length) {
      const bytes = yield* arrived(DOWNLOAD_WAIT_MS, {
        pending: opened.download?.state === "downloading" ? opened.download.url : undefined,
      });
      if (bytes) return { status: "saved" as const, bytes };
      if (preview) return stopped("no-access", "preview", "The publisher provided only a preview.");
    }
    const tried = new Set<string>();
    let signedIn = false;
    for (let step = 0; step < MAX_STEPS; step += 1) {
      yield* invoke("accountWaitForLoad", { settleMs: SETTLE_MS }, tab);
      const page = yield* afterBotCheck;
      if (page === undefined) {
        yield* Effect.annotateCurrentSpan({ [`paper.page.${step}`]: "unreadable" });
        break;
      }
      const state = pageState(page);
      yield* Effect.annotateCurrentSpan({
        [`paper.page.${step}`]: state.state,
        [`paper.status.${step}`]: page.status,
        [`paper.redirected.${step}`]: page.url !== url,
        [`paper.blank.${step}`]: page.url === "about:blank",
        [`paper.buy.${step}`]: page.buy,
      });
      /** A stop on this page; a check that stopped the paper is noted with the page's address. */
      const stop: typeof stopped = (outcome, reason, message) => {
        const block = STOP_BLOCKS[reason];
        if (block !== undefined)
          tabNotes.note({ type: "blocked", tabId: tab, url: page.url, block, feature: "papers" });
        return stopped(outcome, reason, message);
      };
      switch (state.state) {
        case "unreachable":
          return stop("no-access", "unavailable", UNREACHED);
        case "pdf": {
          const bytes = yield* copyInPage(page.url).pipe(Effect.orElseSucceed(() => undefined));
          if (bytes) return { status: "saved" as const, bytes };
          if (preview)
            return stop("no-access", "preview", "The publisher provided only a preview.");
          return stop("no-access", "not-a-paper", "The PDF on the page wasn't this paper.");
        }
        case "pdf-link": {
          // The link many publishers name opens their reader; this address is the file itself.
          const address = pdfAddressFor(state.url) ?? state.url;
          if (!tried.has(address)) {
            tried.add(address);
            const bytes = yield* tryAddress(address, page.url);
            if (bytes) return { status: "saved" as const, bytes };
            continue;
          }
          break;
        }
        case "terms":
          kept = heldTermsTab === undefined;
          if (kept) retain("terms", page.url);
          return {
            ...stop(
              "blocked",
              "terms",
              `${new URL(page.url).hostname} needs the user to review and accept its terms.`,
            ),
            tabId: heldTermsTab ?? tab,
          };
        case "bot-check":
          retain("check", page.url);
          return {
            ...stop(
              "blocked",
              "bot-check",
              `${new URL(page.url).hostname} wants a person to pass its check.`,
            ),
            tabId: tab,
          };
        case "sign-in": {
          const asks = `${new URL(page.url).hostname} asks for a sign-in.`;
          if (signedIn) return stop("needs-sign-in", "sign-in", asks);
          const details = request.university && universityDetails(request.university.details);
          const expected =
            details &&
            isUniversityPage(details, page.url) &&
            !openAthensProxiedSite(new URL(page.url))
              ? request.university?.accountId
              : undefined;
          // Only another prompt at the university itself can hold the university.
          if (request.passive || (request.admitSignIn && !(yield* request.admitSignIn)))
            return {
              ...stop("needs-sign-in", "sign-in", asks),
              ...(request.passive && expected ? { universityPrompt: expected } : {}),
            };
          if (request.beforeSignIn) yield* request.beforeSignIn;
          const result = yield* guardedSignIn({
            page: { tabId: tab, url: page.url },
            profileId,
            signIn: { find: page.url, ...(expected ? { expected } : {}) },
            caller,
          });
          if (result.outcome === "none" || result.outcome === "choose")
            return {
              ...stop("needs-sign-in", "sign-in", asks),
              ...(expected ? { universityPrompt: expected } : {}),
            };
          if (result.unreached) return stop("no-access", "unavailable", UNREACHED);
          // A sign-in waiting at a second factor keeps this tab, for the person to finish there.
          if (result.pending) kept = true;
          if (result.outcome !== "signed-in")
            return {
              ...stop("needs-sign-in", "sign-in", result.message ?? "The sign-in did not finish."),
              ...(result.accountId ? { signInAccountId: result.accountId } : {}),
              ...(result.block ? { signInBlock: result.block } : {}),
            };
          if (request.afterSignIn && !(yield* request.afterSignIn))
            return stop("no-access", "sign-in", "Access changed during sign-in.");
          signedIn = true;
          continue;
        }
        case "refused":
          return stop("blocked", "refused", `${new URL(page.url).hostname} refused this request.`);
        case "institution":
        case "paywall":
        case "unclear":
          break;
      }
      // Some pages don't show their PDF link to a script, though the publisher serves it.
      const guess = pdfAddressFor(page.url);
      if (guess && !tried.has(guess)) {
        tried.add(guess);
        const bytes = yield* tryAddress(guess, page.url);
        if (bytes) return { status: "saved" as const, bytes };
        continue;
      }
      return state.state === "institution"
        ? {
            ...stop(
              "no-access",
              "institution",
              "The publisher asks which institution you're from.",
            ),
            institutionUrl: state.url,
          }
        : state.state === "paywall"
          ? stop("no-access", "paywall", "The publisher offers it for sale here.")
          : stop("no-access", "unclear", "Couldn't find a PDF on this page.");
    }
    if (preview) return stopped("no-access", "preview", "The publisher provided only a preview.");
    return stopped("no-access", "unclear", "Couldn't find a PDF on this page.");
  });
  return yield* run.pipe(
    Effect.tap((result) =>
      Effect.gen(function* () {
        const owner = publisherTabs.get(tab);
        if (!owner || !("tabId" in result) || result.tabId !== tab) return;
        const idle = [...publisherTabs].filter(([, entry]) => !entry.observed);
        if (idle.length > MAX_IDLE_PUBLISHER_TABS) {
          const first = idle[0]!;
          publisherTabs.delete(first[0]);
          yield* first[1].close.pipe(Effect.forkDetach);
        }
        // Abandoned hidden tabs must not keep a browser alive indefinitely.
        yield* Effect.sleep("30 minutes").pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (publisherTabs.get(tab) !== owner) return Effect.void;
              publisherTabs.delete(tab);
              return owner.close;
            }),
          ),
          Effect.forkDetach,
        );
      }),
    ),
    Effect.ensuring(
      Effect.suspend(() => (kept ? Effect.void : invoke("close", {}, tab).pipe(Effect.ignore))),
    ),
  );
});
