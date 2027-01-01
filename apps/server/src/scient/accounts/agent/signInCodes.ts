// oxlint-disable effecttsgo/node-builtin-import -- Opaque request ids use the operating system CSPRNG.
import * as NodeCrypto from "node:crypto";
import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { SIGN_IN_CODE_REQUEST_PREFIX } from "@t3tools/shared/scientAccountSecretRequest";
import { McpInvocationContext } from "../../../mcp/McpInvocationContext.ts";
import { OrchestratorMcpService } from "../../../mcp/OrchestratorMcpService.ts";
import { SecretRequests } from "../../../secrets/SecretRequests.ts";
import { AccountsService, type AccountSessionScope } from "../AccountsService.ts";
import { chooseCodeFor, usedKeys } from "../signIn/codeChoice.ts";
import { readCodesFresh } from "../signIn/codeSourcesHelper.ts";
import type { ConnectedCodeLook, ConnectedCodeRead } from "../signIn/connectedCodeSources.ts";
import { codeSenderSites } from "../signIn/mailCodes.ts";
import { serviceIdentity, type CodeCandidate } from "../signIn/messageCodes.ts";

/** A texted code is stamped by the phone, whose clock may run a little behind; only for offering. */
const CLOCK_SLACK_MS = 10_000;
/** A person's tab can reach the code box before its watcher starts. Earlier matches need a click. */
const EARLY_OFFER_MS = 60_000;
/** Give a newly sent code one quicker second look after a clean empty read. */
const FIRST_RETRY_MS = 3_000;
const CONNECTED_LOOK_GAP_MS = 10_000;
/** A message whose code went into a page is not used again for an hour. */
const USED_FOR_MS = 60 * 60_000;

export interface CodeReaderObservation {
  readonly source: "messages" | "mail" | "whatsapp" | "outlook";
  readonly outcome: "found" | "empty" | "timeout" | "unavailable";
}

interface ConnectedStep {
  readonly since: number;
  readonly requestedAt: number | undefined;
  readonly version: number;
  readonly answers: Map<string, ConnectedCodeRead>;
  started: number;
  reads: number;
  fiber?: Fiber.Fiber<void>;
}

/** The highest-priority result per kind, never a mailbox id, sender, time or code. */
function summarize(reads: ReadonlyArray<CodeReaderObservation>) {
  const priority = { empty: 0, unavailable: 1, timeout: 2, found: 3 };
  const result = new Map<CodeReaderObservation["source"], CodeReaderObservation>();
  for (const read of reads) {
    const old = result.get(read.source);
    if (!old || priority[read.outcome] > priority[old.outcome]) result.set(read.source, read);
  }
  return [...result.values()];
}

/**
 * The engine's ways of getting a code, for every sign-in. The private card reaches every device the
 * user has, and never completes when no one can answer, so the page and the sources keep the
 * sign-in going. This Mac's codes are on unless turned off (after Full Disk Access); a mailbox or
 * WhatsApp only once the person turned it on.
 */
export const signInCodes = Effect.fn("AccountsAgent.signInCodes")(function* (
  scope: AccountSessionScope,
  account: Pick<AccountSummary, "name" | "details">,
  /** The attempt's site and identity (`attemptKey`). */
  key: string,
  /** The tab it signs in on, when it is the person's own: a sign-in kept in another is a rival. */
  tabId?: PreviewTabId,
) {
  const accounts = yield* AccountsService;
  const attempts = yield* accounts.signInAttempts;
  const orchestrator = yield* Effect.serviceOption(OrchestratorMcpService);
  const caller = yield* Effect.serviceOption(McpInvocationContext);
  const requests = yield* Effect.serviceOption(SecretRequests);
  const sites = "sites" in account.details ? account.details.sites : [];
  const username = "username" in account.details ? account.details.username : undefined;
  // The words that name this service and no sibling; shared, its codes are the person's to tap.
  const { service, shared } = serviceIdentity({ name: account.name, sites });
  // Read before every entry: turning the switches off stops an open wait at once.
  const enabled = accounts.codeSourcesOn;
  // By the login's own registrable sites: an attempt key names a login, not always its site.
  const own = codeSenderSites(sites).filter(Boolean);
  const rows = yield* accounts.snapshot.pipe(
    Effect.map(({ accounts }) => accounts),
    Effect.orElseSucceed(() => []),
  );
  const sitesOf = new Map(
    rows.map((row) => [
      row.accountId,
      "sites" in row.details ? codeSenderSites(row.details.sites) : [],
    ]),
  );
  // From the start: a rival's code can arrive between its submit and its first look.
  const waiter = NodeCrypto.randomUUID();
  for (const site of own)
    attempts.codeWaits.set(site, (attempts.codeWaits.get(site) ?? new Set<string>()).add(waiter));
  /** Another sign-in on the site, running or kept at a code, could be waiting for any code. */
  const alone = () =>
    own.every((site) => attempts.codeWaits.get(site)?.size === 1) &&
    ![...attempts.pending].some(
      ([other, kept]) =>
        (other !== key || (tabId !== undefined && kept.tabId !== tabId)) &&
        // A row made since this sign-in began may be on the site too.
        (sitesOf.get(kept.accountId) ?? own).some((site) => own.includes(site)),
    );
  let inserted: CodeCandidate | undefined;
  let firstStep: Pick<ConnectedStep, "since" | "requestedAt"> | undefined;
  let connected: ConnectedStep | undefined;
  let observations: ReadonlyArray<CodeReaderObservation> = [];
  return {
    askCode: (asked: string): Effect.Effect<string> => {
      const { projectId } = scope;
      if (
        Option.isNone(orchestrator) ||
        Option.isNone(caller) ||
        Option.isNone(requests) ||
        projectId === undefined ||
        scope.unattended
      )
        return Effect.never;
      return orchestrator.value
        .requestSecret(caller.value, {
          label: `Code for ${asked}`,
          reason: `${asked} sent a sign-in code for ${account.name}. It goes straight into the page.`,
          placeholder: "123456",
          clientRequestId: `${SIGN_IN_CODE_REQUEST_PREFIX}${NodeCrypto.randomUUID()}`,
        })
        .pipe(
          Effect.flatMap((answer) =>
            answer.status === "saved" && "secretRef" in answer
              ? requests.value.consume({ ref: answer.secretRef, projectId })
              : Effect.never,
          ),
          Effect.map((code) => code.trim()),
          Effect.catch(() => Effect.never),
        );
    },
    codes: {
      enabled,
      observations: () => observations,
      version: accounts.codeSourcesVersion,
      look: Effect.fn("AccountsAgent.lookForCodes")(function* (look: {
        readonly since: number;
        readonly requestedAt: number | undefined;
        /** The host of the page whose box takes the code. */
        readonly host?: string;
      }) {
        const now = yield* Clock.currentTimeMillis;
        for (const [used, until] of attempts.usedCodes)
          if (until <= now) attempts.usedCodes.delete(used);
        firstStep ??= { since: look.since, requestedAt: look.requestedAt };
        const early =
          look.since === firstStep.since &&
          look.requestedAt === firstStep.requestedAt &&
          (tabId !== undefined || look.requestedAt === undefined);
        const ordinarySince = look.since - CLOCK_SLACK_MS;
        const sinceMs = early ? look.since - EARLY_OFFER_MS : ordinarySince;
        const codeLook = { sinceMs, service, ...(shared ? { shared } : {}), sites, username };
        const version = yield* accounts.codeSourcesVersion;
        if (
          connected?.since !== look.since ||
          connected.requestedAt !== look.requestedAt ||
          connected.version !== version
        ) {
          const previous = connected;
          const earlier = previous?.fiber;
          const answers = new Map<string, ConnectedCodeRead>();
          // A switch change invalidates diagnostics, but another source's offer stays
          // clickable during the new read. A new challenge always starts empty.
          if (previous?.since === look.since && previous.requestedAt === look.requestedAt) {
            for (const { sourceId, found } of previous.answers.values()) {
              if (found.length && (yield* accounts.codeSourceOn(sourceId)))
                answers.set(sourceId, { sourceId, found });
            }
          }
          connected = {
            since: look.since,
            requestedAt: look.requestedAt,
            version,
            answers,
            started: -Infinity,
            reads: 0,
          };
          observations = [];
          if (earlier !== undefined) yield* Effect.forkDetach(Fiber.interrupt(earlier));
        }
        // Each read writes only to its own step. A late answer from a replaced step or an
        // earlier set of switches cannot put a code back on the card.
        const step = connected;
        const retryEarly =
          step.reads === 1 &&
          step.answers.size > 0 &&
          [...step.answers.values()].every((answer) => !answer.issue && !answer.found.length);
        if (
          !step.fiber &&
          now - step.started >= (retryEarly ? FIRST_RETRY_MS : CONNECTED_LOOK_GAP_MS)
        ) {
          step.reads++;
          const onRead = (answer: ConnectedCodeRead) => {
            const previous = step.answers.get(answer.sourceId);
            step.answers.set(
              answer.sourceId,
              answer.issue && previous ? { ...answer, found: previous.found } : answer,
            );
          };
          const request: ConnectedCodeLook = { ...codeLook, onRead };
          step.started = now;
          step.fiber = yield* accounts.readConnectedCodes(request).pipe(
            // Also accept a service that only returns its final batch.
            Effect.map((answers) => answers.forEach(onRead)),
            Effect.ensuring(
              Effect.sync(() => {
                delete step.fiber;
              }),
            ),
            Effect.forkDetach,
          );
        }
        // Start the connected readers before the Mac worker. A slow listing doesn't delay
        // another source's codes, and a local database failure doesn't hide the other one.
        const mac = (yield* accounts.macCodesOn) ? yield* readCodesFresh(codeLook) : [];
        const answers = yield* Effect.filter([...step.answers.values()], ({ sourceId }) =>
          accounts.codeSourceOn(sourceId),
        );
        if ((yield* accounts.codeSourcesVersion) !== version)
          return { automatic: undefined, offered: [] };
        const reads = [
          ...mac,
          ...answers.map(({ sourceId, found, issue }) => ({
            source: sourceId === "whatsapp" ? ("whatsapp" as const) : ("outlook" as const),
            found: found.filter((candidate) => candidate.sourceId === sourceId),
            issue,
          })),
        ];
        // Only service-specific or bound codes get the extra look-back. The automatic
        // threshold remains the actual request, including in a person's own tab.
        const found = reads
          .flatMap((read) => read.found)
          .filter(
            (candidate) =>
              candidate.at > sinceMs &&
              (candidate.at > ordinarySince ||
                candidate.named === undefined ||
                candidate.bound !== undefined),
          );
        const choice = chooseCodeFor(found, {
          used: new Set(attempts.usedCodes.keys()),
          alone: alone(),
          requestedAt:
            early && look.requestedAt !== undefined
              ? Math.max(look.since, look.requestedAt)
              : look.requestedAt,
          confirmed: yield* accounts.codeSenders(own),
          sites: new Set(own),
          host: look.host,
        });
        observations = summarize([
          ...observations,
          ...reads.map(
            (read) =>
              ({
                source: read.source,
                outcome:
                  read.issue ??
                  (read.found.some((item) =>
                    choice.offered.some((offer) => offer.code === item.code),
                  )
                    ? "found"
                    : "empty"),
              }) as const,
          ),
        ]);
        if (choice.offered.length > 1) return { ...choice, codeIssue: "multiple" as const };
        if (choice.offered.length || !reads.length) return choice;
        if (reads.some((read) => read.issue === "timeout"))
          return { ...choice, codeIssue: "timeout" as const };
        if (reads.some((read) => read.issue))
          return { ...choice, codeIssue: "unavailable" as const };
        // Keep a completed empty result visible during a background refresh.
        return step.fiber && !answers.length ? choice : { ...choice, codeIssue: "empty" as const };
      }),
      /** One the person sent themselves, or replaced, says nothing about its sender. */
      used: (candidate: CodeCandidate | undefined, sent: boolean) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            inserted = sent ? candidate : undefined;
            for (const used of candidate ? usedKeys(candidate) : [])
              attempts.usedCodes.set(used, now + USED_FOR_MS);
          }),
        ),
      /** The sign-in worked after a found code: its sender is this site's from now on. */
      worked: Effect.suspend(() =>
        inserted?.sender ? accounts.noteCodeSender(own, inserted.sender) : Effect.void,
      ),
      /** Ends once the mailbox and WhatsApp read under way has, at once when none is. */
      settled: Effect.suspend(() =>
        connected?.fiber === undefined
          ? Effect.void
          : Fiber.await(connected.fiber).pipe(Effect.asVoid),
      ),
      /** Whether the source a code came from is still on, read right before it would go in. */
      sourceOn: (candidate: CodeCandidate) => accounts.codeSourceOn(candidate.sourceId),
      release: Effect.suspend(() => {
        for (const site of own) {
          const waiting = attempts.codeWaits.get(site);
          waiting?.delete(waiter);
          if (waiting?.size === 0) attempts.codeWaits.delete(site);
        }
        return connected?.fiber === undefined ? Effect.void : Fiber.interrupt(connected.fiber);
      }),
    },
  };
});
