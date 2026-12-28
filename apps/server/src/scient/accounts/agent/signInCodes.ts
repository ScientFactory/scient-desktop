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
import { codeSenderSites } from "../signIn/mailCodes.ts";
import { serviceIdentity, type CodeCandidate } from "../signIn/messageCodes.ts";

/** A texted code is stamped by the phone, whose clock may run a little behind; only for offering. */
const CLOCK_SLACK_MS = 10_000;
/** A mailbox or WhatsApp is asked at most this often during one wait. */
const CONNECTED_LOOK_GAP_MS = 10_000;
/** A message whose code went into a page is not used again for an hour. */
const USED_FOR_MS = 60 * 60_000;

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
  /**
   * The latest read of the mailboxes and WhatsApp: when it ended, under which switches, and for
   * which code step (`sinceMs`); a later step never sees an earlier step's codes.
   */
  let connected: {
    readonly at: number;
    readonly version: number;
    readonly sinceMs: number;
    readonly found: ReadonlyArray<CodeCandidate>;
    readonly issue?: "empty" | "timeout" | "unavailable";
  } = { at: -Infinity, version: -1, sinceMs: Number.NaN, found: [] };
  /** A read under way: the wait never waits on a connector, it uses the latest read's codes. */
  let reading: { readonly sinceMs: number; fiber?: Fiber.Fiber<void> } | undefined;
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
        const codeLook = {
          sinceMs: look.since - CLOCK_SLACK_MS,
          service,
          ...(shared ? { shared } : {}),
          sites,
          username,
        };
        // Every code in Messages and Mail since then, read by a new process each look.
        const onMac = (yield* accounts.macCodesOn) ? yield* readCodesFresh(codeLook) : [];
        // Mailboxes and WhatsApp are services: asked in the background, less often, and again
        // after any switch changes or a new code step. A source turned off offers nothing more.
        const version = yield* accounts.codeSourcesVersion;
        const { sinceMs } = codeLook;
        const sameStep = connected.sinceMs === sinceMs;
        if (
          reading?.sinceMs !== sinceMs &&
          (!sameStep ||
            connected.version !== version ||
            now - connected.at >= CONNECTED_LOOK_GAP_MS)
        ) {
          const earlier = reading?.fiber;
          if (earlier !== undefined) yield* Effect.forkDetach(Fiber.interrupt(earlier));
          const run: { readonly sinceMs: number; fiber?: Fiber.Fiber<void> } = { sinceMs };
          reading = run;
          run.fiber = yield* accounts.readConnectedCodes(codeLook).pipe(
            Effect.flatMap((answered) =>
              Clock.currentTimeMillis.pipe(
                Effect.map((at) => {
                  // A read a later one replaced is stale: an earlier step's, or older switches'.
                  if (reading !== run) return;
                  const read = new Set(
                    answered.filter((r) => !r.issue).map(({ sourceId }) => sourceId),
                  );
                  // A source that failed or didn't answer this time keeps what it found before.
                  const kept =
                    connected.sinceMs === sinceMs
                      ? connected.found.filter((candidate) => !read.has(candidate.sourceId ?? ""))
                      : [];
                  connected = {
                    at,
                    version,
                    sinceMs,
                    ...(answered.length
                      ? {
                          issue: answered.some((r) => r.issue === "timeout")
                            ? ("timeout" as const)
                            : answered.some((r) => r.issue)
                              ? ("unavailable" as const)
                              : ("empty" as const),
                        }
                      : {}),
                    found: [...kept, ...answered.flatMap(({ found }) => found)],
                  };
                }),
              ),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (reading === run) reading = undefined;
              }),
            ),
            Effect.forkDetach,
          );
        }
        const stillOn = sameStep
          ? yield* Effect.filter(connected.found, (candidate) =>
              candidate.at > sinceMs
                ? accounts.codeSourceOn(candidate.sourceId)
                : Effect.succeed(false),
            )
          : [];
        const found = [...onMac, ...stillOn];
        const choice = chooseCodeFor(found, {
          used: new Set(attempts.usedCodes.keys()),
          alone: alone(),
          requestedAt: look.requestedAt,
          confirmed: yield* accounts.codeSenders(own),
          sites: new Set(own),
          host: look.host,
        });
        const codeIssue =
          choice.offered.length > 1
            ? ("multiple" as const)
            : !choice.automatic &&
                !choice.offered.length &&
                sameStep &&
                connected.version === version
              ? connected.issue
              : undefined;
        return codeIssue ? { ...choice, codeIssue } : choice;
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
        reading?.fiber === undefined ? Effect.void : Fiber.await(reading.fiber).pipe(Effect.asVoid),
      ),
      /** Whether the source a code came from is still on, read right before it would go in. */
      sourceOn: (candidate: CodeCandidate) => accounts.codeSourceOn(candidate.sourceId),
      release: Effect.suspend(() => {
        for (const site of own) {
          const waiting = attempts.codeWaits.get(site);
          waiting?.delete(waiter);
          if (waiting?.size === 0) attempts.codeWaits.delete(site);
        }
        return reading?.fiber === undefined ? Effect.void : Fiber.interrupt(reading.fiber);
      }),
    },
  };
});
