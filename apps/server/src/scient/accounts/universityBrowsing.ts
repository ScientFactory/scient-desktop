import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type {
  AccountId,
  AccountFilledTab,
  AccountsSnapshot,
  AccountSummary,
  UniversityBrowseInput,
} from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isLocalLoopbackHost, isPrivateNetworkHost } from "@t3tools/shared/hostClassification";
import {
  openAthensLink,
  publisherOf,
  universityDetails,
  usesOpenAthens,
} from "@t3tools/shared/scientPaperLinks";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { reconnectUniversity, userRunInvocation } from "./checkAccounts.ts";
import { signedOutHere } from "./signOuts.ts";
import { AccountsService } from "./AccountsService.ts";
import { articleUniversities } from "@t3tools/shared/scientAccountSignIn";
import { isUniversityPage } from "./signInTabs.ts";
import { routeSteps, routeUniversities, type RouteStep } from "../papers/paperRoutes.ts";
import { workedAt } from "../papers/paperAttempt.ts";

/** A journal recognises a reader for hours once their university vouched for them. */
const ROUTED_MEMORY_MS = 6 * 60 * 60 * 1000;
/** A journal OpenAthens has no way into for this university isn't asked about again soon. */
const NO_ROUTE_MEMORY_MS = 60 * 60 * 1000;

/** A reroute counts as access only once the journal's own page came back to the tab: until then. */
const CONFIRM_MS = 2 * 60 * 1000;
/** Someone has read an article this long as it is: it isn't reloaded under them any more. */
const RECONNECT_WAIT = "60 seconds";

/**
 * Per profile and journal: when it was brought in, or found to have no way in through a university.
 * `through` marks a reroute not yet confirmed, through that row.
 */
const remembered = new Map<
  string,
  {
    readonly at: number;
    readonly forMs: number;
    readonly through?: AccountId;
    readonly tab?: Pick<UniversityBrowseInput, "threadId" | "tabId" | "profileId">;
    readonly proxyHost?: string;
  }
>();

/** Only the tab just sent to this university can request its normal password sign-in. */
export function takeUniversityRoute(tab: AccountFilledTab, accountId: AccountId, now: number) {
  for (const [key, pending] of remembered) {
    if (
      pending.through === accountId &&
      pending.tab?.threadId === tab.threadId &&
      pending.tab.tabId === tab.tabId &&
      pending.tab.profileId === tab.universityProfileId &&
      now - pending.at < CONFIRM_MS
    ) {
      const { tab: _spent, ...confirmation } = pending;
      remembered.set(key, confirmation);
      return true;
    }
  }
  return false;
}

/**
 * Reads the page as a journal article only when it names a DOI or a journal for indexers, as
 * journals do; a page with neither is left alone.
 */
export const articlePageScript = String.raw`(() => {
  const read = (name) => document.querySelector('meta[name="' + name + '" i]')?.getAttribute("content") ?? "";
  const doi = ["citation_doi", "prism.doi", "publication_doi", "dc.identifier", "dc.identifier.doi"]
    .map((name) => /\b(10\.\d{4,9}\/[^\s"<>]+)/.exec(read(name))?.[1])
    .find(Boolean);
  const journal = read("citation_journal_title");
  return doi || journal ? { url: location.href, doi: doi ?? null } : null;
})()`;
const ArticlePage = Schema.Struct({ url: Schema.String, doi: Schema.NullOr(Schema.String) });
const decodeArticle = Schema.decodeUnknownOption(Schema.NullOr(ArticlePage));

/** Where the page is now, to tell whether the person is still on it. */
const whereScript = "location.href";

/** The same page, whatever part of it is in view: an article is named by its path and query. */
const samePage = (a: string, b: string) => {
  if (!URL.canParse(a) || !URL.canParse(b)) return false;
  const [first, second] = [new URL(a), new URL(b)];
  return (
    first.origin === second.origin &&
    first.pathname === second.pathname &&
    first.search === second.search
  );
};

/**
 * What OpenAthens is told about the article: its address without the query or fragment, which can
 * carry a person's own details. OpenAthens answers DOI links only some of the time.
 */
export const openAthensTarget = (articleUrl: string) => {
  const page = new URL(articleUrl);
  return `${page.origin}${page.pathname}`;
};

type Answer =
  | { readonly kind: "route"; readonly url: string }
  | { readonly kind: "none" }
  | { readonly kind: "unknown" };

/** OpenAthens hands back the journal's own way in, or says it has none for this university. */
const askOpenAthens = Effect.fn("University.askOpenAthens")(
  function* (domain: string, target: string) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* http.execute(HttpClientRequest.get(openAthensLink(domain, target)));
    const location = response.headers["location"];
    if (
      response.status >= 300 &&
      response.status < 400 &&
      location !== undefined &&
      URL.canParse(location) &&
      new URL(location).protocol === "https:"
    )
      return samePage(location, target)
        ? ({ kind: "none" } satisfies Answer)
        : ({ kind: "route", url: location } satisfies Answer);
    return (response.status === 200 ? { kind: "none" } : { kind: "unknown" }) satisfies Answer;
  },
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
  Effect.provide(FetchHttpClient.layer),
  Effect.timeoutOption("8 seconds"),
  Effect.map(Option.getOrElse((): Answer => ({ kind: "unknown" }))),
  Effect.orElseSucceed((): Answer => ({ kind: "unknown" })),
);

/**
 * Where one of the shared route steps goes for a page the person opened: OpenAthens is asked on
 * the server, without following it; a library link that already rewrote the page goes nowhere.
 */
const stepAnswer = Effect.fn("University.stepAnswer")(function* (
  step: RouteStep,
  article: { readonly url: string },
) {
  const details = step.account && universityDetails(step.account.details);
  if (!details) return { kind: "none" } satisfies Answer;
  const { institution, proxyUrl } = details;
  if (
    step.route === "university" &&
    institution &&
    usesOpenAthens(institution) &&
    step.url === openAthensLink(institution.domain, article.url)
  )
    return yield* askOpenAthens(institution.domain, openAthensTarget(article.url));
  if (step.route === "library" && proxyUrl) {
    const proxyHost = URL.canParse(proxyUrl) ? new URL(proxyUrl).hostname : undefined;
    if (proxyHost !== undefined && new URL(article.url).hostname.endsWith(proxyHost))
      return { kind: "none" } satisfies Answer;
  }
  return { kind: "route", url: step.url } satisfies Answer;
});

/**
 * Reloads a journal article once through a university enabled in this profile, signing back in
 * first, in the background, where its session ended and Scient can alone. Only articles on the
 * public web; OpenAthens learns the article's plain address, nothing else the person browses.
 */
export const openThroughUniversity = Effect.fn("University.browse")(function* (
  input: UniversityBrowseInput,
  environmentId: EnvironmentId,
  snapshot: AccountsSnapshot,
) {
  if (!URL.canParse(input.url)) return { routed: false };
  const page = new URL(input.url);
  if (
    page.protocol !== "https:" ||
    isLocalLoopbackHost(page.hostname) ||
    isPrivateNetworkHost(page.hostname)
  )
    return { routed: false };
  const worked = workedAt(publisherOf(input.url));
  const now = yield* Clock.currentTimeMillis;
  const allowed = articleUniversities(snapshot, input.profileId, now);
  if (!allowed.length) return { routed: false };
  const candidates = routeUniversities(
    allowed.filter((account) => !isUniversityPage(universityDetails(account.details)!, input.url)),
    worked,
  );
  // A journal brought in through any university stays in; a university with no way in is skipped.
  const routedKey = `${input.profileId}:${page.hostname}`;
  const noneKey = (account: AccountSummary) =>
    `${input.profileId}:${account.accountId}:${page.hostname}`;
  const known = (key: string, at: number) => {
    const last = remembered.get(key);
    return last !== undefined && at - last.at < last.forMs;
  };
  if (known(routedKey, now)) return { routed: false };
  // A reroute waits for its own tab to come back with the article; no other call confirms it.
  const pendingKey = `${routedKey}|${input.tabId}`;
  // A library proxy rewrites the host. Its session covers only proxied pages.
  // Confirm its own return without suppressing the rewrite for the next raw link.
  const viaProxy = allowed
    .flatMap((row) => {
      const proxy = universityDetails(row.details)?.proxyUrl;
      if (!proxy || !URL.canParse(proxy)) return [];
      const suffix = "." + new URL(proxy).hostname.replace(/^login[.]/u, "");
      if (!page.hostname.endsWith(suffix)) return [];
      const encoded = page.hostname.slice(0, -suffix.length);
      // Some proxy hosts keep dots, others replace them with hyphens and
      // escape an original hyphen by doubling it. The article path can change.
      const escaped = encoded
        .split("--")
        .map((part) => part.replaceAll("-", "."))
        .join("-");
      return [encoded, encoded.replaceAll("-", "."), escaped]
        .map((host) => `${input.profileId}:${host}|${input.tabId}`)
        .filter((key) => remembered.get(key)?.proxyHost === suffix.slice(1));
    })
    .find((key) => known(key, now));
  const pending = remembered.get(pendingKey);
  const confirming = pending && now - pending.at < CONFIRM_MS ? pending : undefined;
  if (pending?.through !== undefined && !confirming) {
    // It never came back: that way in led elsewhere, so the next university may be tried.
    remembered.delete(pendingKey);
    remembered.set(`${input.profileId}:${pending.through}:${page.hostname}`, {
      at: now,
      forMs: NO_ROUTE_MEMORY_MS,
    });
  }
  const untried = candidates.filter((account) => !known(noneKey(account), now));
  if (untried.length === 0 && !confirming && !viaProxy) return { routed: false };
  // Each page asks for itself: one the person left stops on its own before navigating.
  return yield* Effect.gen(function* () {
    const broker = yield* PreviewAutomationBroker;
    const invoke = <A>(
      operation: "status" | "evaluate" | "navigate" | "accountWaitForLoad",
      body: unknown,
    ) =>
      broker.invoke<A>({
        scope: userRunInvocation(input.threadId, environmentId),
        operation,
        input: body,
        tabId: input.tabId,
        updateCurrentTab: false,
      });
    // The browser owns the tab's profile. A delayed request must never switch profiles.
    const status = yield* invoke<PreviewAutomationStatus>("status", {});
    const tab = status.tabs?.find((item) => item.tabId === input.tabId);
    if (!tab || (tab.profileId ?? DEFAULT_BROWSER_PROFILE_ID) !== input.profileId)
      return { routed: false };
    // A journal's page can take seconds; it says it is an article once it has loaded.
    yield* invoke("accountWaitForLoad", {}).pipe(Effect.ignore);
    const read = yield* invoke<unknown>("evaluate", { expression: articlePageScript }).pipe(
      Effect.orElseSucceed(() => null),
    );
    const article = Option.getOrNull(decodeArticle(read));
    // The person may have moved on while the page was read.
    if (!article || !samePage(article.url, input.url)) return { routed: false };
    if (viaProxy) {
      remembered.delete(viaProxy);
      return { routed: false };
    }
    // Returning to the journal confirms routing. Only a download verifies PDF access.
    if (confirming) {
      remembered.delete(pendingKey);
      // Going Back to a raw link never transfers the proxy's session to it.
      if (!confirming.proxyHost)
        remembered.set(routedKey, { at: yield* Clock.currentTimeMillis, forMs: ROUTED_MEMORY_MS });
      return { routed: false };
    }
    // The shared route steps, the one that last worked at this publisher first.
    const steps = routeSteps(
      { landingUrl: article.url, articleUrl: article.url },
      untried,
      worked,
    ).filter((step) => step.account !== undefined);
    for (const step of steps) {
      const listed = step.account!;
      if (yield* signedOutHere(listed, input.profileId)) continue;
      const answer = yield* stepAnswer(step, article);
      const lastOfRow = !steps.some(
        (other) => steps.indexOf(other) > steps.indexOf(step) && other.account === listed,
      );
      if (answer.kind === "none" && lastOfRow)
        remembered.set(noneKey(listed), {
          at: yield* Clock.currentTimeMillis,
          forMs: NO_ROUTE_MEMORY_MS,
        });
      if (answer.kind !== "route") continue;
      // Its session ended. The sign-in goes on if this page stops waiting: the next one needs it.
      const university =
        listed.signIn?.state === "signed-in"
          ? listed
          : yield* reconnectUniversity(listed.accountId, environmentId).pipe(
              Effect.forkDetach,
              Effect.flatMap(Fiber.join),
              Effect.timeoutOption(RECONNECT_WAIT),
              Effect.map(Option.getOrUndefined),
            );
      if (!university) return { routed: false };
      // The way in was read from the row as listed. Edited meanwhile, the next article reads it anew.
      if (
        university !== listed &&
        !routeSteps({ landingUrl: article.url, articleUrl: article.url }, [university]).some(
          (now) => now.route === step.route && now.url === step.url,
        )
      )
        return { routed: false };
      const at = yield* Clock.currentTimeMillis;
      // Only the page the person is still on is reloaded; a newer one is theirs.
      const still = yield* invoke<unknown>("evaluate", { expression: whereScript }).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (typeof still !== "string" || !samePage(still, article.url)) return { routed: false };
      // Another page of this journal may have been brought in meanwhile.
      if (known(routedKey, at)) return { routed: false };
      // Read again right before navigating: the person may have signed out of it meanwhile.
      if (yield* signedOutHere(university, input.profileId)) return { routed: false };
      const current = yield* (yield* AccountsService).snapshot;
      if (
        !articleUniversities(current, input.profileId, at).some(
          (row) =>
            row.accountId === university.accountId &&
            row.updatedAt === university.updatedAt &&
            row.signIn?.state === "signed-in",
        )
      )
        return { routed: false };
      const proxy =
        step.route === "library" ? new URL(step.url).hostname.replace(/^login[.]/u, "") : undefined;
      remembered.set(pendingKey, {
        at,
        forMs: CONFIRM_MS,
        through: university.accountId,
        tab: { threadId: input.threadId, tabId: input.tabId, profileId: input.profileId },
        ...(proxy && proxy !== "go.openathens.net" ? { proxyHost: proxy } : {}),
      });
      const moved = yield* invoke("navigate", { url: answer.url }).pipe(Effect.option);
      if (Option.isNone(moved)) remembered.delete(pendingKey);
      return { routed: Option.isSome(moved) };
    }
    return { routed: false };
  });
});
