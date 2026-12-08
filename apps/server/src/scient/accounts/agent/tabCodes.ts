// @effect-diagnostics nodeBuiltinImport:off -- Opaque attempt ids use the operating system CSPRNG.
import * as NodeCrypto from "node:crypto";
import {
  BrowserProfileId,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  type AccountSummary,
  type AccountTabCodeInput,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import { attemptKeys, signInsForTab } from "@t3tools/shared/scientAccountSignIn";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { siteLimiting } from "../AccountDecisions.ts";
import { AccountsService } from "../AccountsService.ts";
import { SignInDetection, signInDetectionScript } from "../signIn/detection.ts";
import { signIn } from "../signIn/engine.ts";
import { previewInvoker } from "./broker.ts";
import { signInCodes } from "./signInCodes.ts";

/** A code step in the person's own tab waits this long, about as long as a sent code lasts. */
const TAB_CODE_WAIT = { waitMs: 10 * 60_000, lookGapMs: 2_000, learnOrigins: false };

const decodeDetection = Schema.decodeUnknownOption(SignInDetection);

/**
 * The login a code box in the person's own tab belongs to, or nothing: a tab Scient signs in on
 * already, an agent's tab, a private window, a page off the reported origin, a site where more
 * than one identity could be signing in, or a box with no sign-in behind it.
 */
export const tabCodeLogin = Effect.fn("AccountsAgent.tabCodeLogin")(function* (
  input: AccountTabCodeInput,
) {
  const accounts = yield* AccountsService;
  const attempts = yield* accounts.attempts;
  if (attempts.some(({ tabId, threadId }) => tabId === input.tabId && threadId === input.threadId))
    return undefined;
  const invoke = previewInvoker(yield* PreviewAutomationBroker, yield* AgentInvocationContext, {
    updateCurrentTab: false,
  });
  const status = yield* invoke<PreviewAutomationStatus>("status", {}, input.tabId).pipe(
    Effect.option,
  );
  const tab = Option.getOrUndefined(status)?.tabs?.find(({ tabId }) => tabId === input.tabId);
  const url = tab?.url ? URL.parse(tab.url) : null;
  const profileId = tab?.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  if (
    !tab ||
    tab.owner === "agent" ||
    url === null ||
    url.protocol !== "https:" ||
    url.origin !== input.origin ||
    profileId === INCOGNITO_BROWSER_PROFILE_ID
  )
    return undefined;
  const { accounts: rows } = yield* accounts.snapshot;
  const keyOf = attemptKeys(rows);
  const fitting = signInsForTab(rows, url.href, profileId);
  const keys = new Set(fitting.map(keyOf));
  const account = fitting[0];
  if (keys.size !== 1 || account?.details.kind !== "website") return undefined;
  // With no sign-in seen before the box, the page must say the code was texted or mailed, or name
  // an authenticator. A word alone doesn't do: "ZIP code" and "Promo code" say "code".
  if (input.evidence === undefined) {
    const read = yield* invoke<unknown>(
      "evaluate",
      { expression: signInDetectionScript, world: "accounts" },
      input.tabId,
    ).pipe(Effect.option);
    const page = Option.getOrUndefined(Option.flatMap(read, decodeDetection));
    if (
      page === undefined ||
      page.origin !== input.origin ||
      !page.otp ||
      page.username ||
      page.password ||
      !(page.via === "text" || page.otpSent !== undefined || page.otpApp === true)
    )
      return undefined;
  }
  return { account, key: keyOf(account), profileId };
});

/**
 * Answers the code step of a sign-in the person makes in their own tab, as Scient's own sign-ins
 * do: the codes Scient finds are offered for Insert there, in Needs you and on the phone, and one
 * that is certain goes in by itself. Nothing else is typed and the tab never moves. The tab is
 * the sign-in's while it waits, so no agent reads the code. Ends once the page is past the code.
 */
export const answerTabCode = Effect.fn("AccountsAgent.answerTabCode")(function* (
  input: AccountTabCodeInput,
  found: { readonly account: AccountSummary; readonly key: string; readonly profileId: string },
) {
  const accounts = yield* AccountsService;
  const { account, key } = found;
  const invocation = yield* AgentInvocationContext;
  const session = { threadId: invocation.threadId, projectId: undefined, unattended: false };
  const attemptId = NodeCrypto.randomUUID();
  const codes = yield* signInCodes(session, account, key, input.tabId);
  const limiting = siteLimiting({ signIn: account.signIn }, yield* Clock.currentTimeMillis);
  yield* accounts.setAttempt({
    attemptId,
    threadId: input.threadId,
    tabId: input.tabId,
    accountId: account.accountId,
    state: "person",
    profileId: BrowserProfileId.make(found.profileId),
  });
  const ran = yield* signIn(session, account, {}, input.tabId, {
    userRun: true,
    personTab: true,
    codeOnly: true,
    attemptId,
    person: TAB_CODE_WAIT,
    // The submit before this step was the person's, just now: codes after it are its answer.
    resume: { submissions: [], submittedAt: yield* Clock.currentTimeMillis },
    // During a limit the person's sign-in is by hand: no code goes in without them.
    ...(limiting
      ? {}
      : {
          codes: codes.codes,
          backupCode: accounts.takeBackupCode(account.accountId),
          // Offered at a box that may take it, and read only once the person taps it.
          ...(account.secrets.totp === undefined
            ? {}
            : {
                offerKey: accounts.resolveSecrets(account.accountId, ["totp"]).pipe(
                  Effect.map(({ totp }) => totp),
                  Effect.orElseSucceed(() => undefined),
                ),
              }),
        }),
  }).pipe(
    Effect.ensuring(codes.codes.release.pipe(Effect.andThen(accounts.removeAttempt(attemptId)))),
  );
  if (codeAccepted(ran)) yield* codes.codes.worked;
  return ran;
});

/**
 * The site took the code Scient found: signed in, or past the code step on the site asking nothing
 * (a wrong code brings the box back). A follow-up such as "Stay signed in?" or a sign-out hidden
 * in a menu never reads as signed in, so the step being past is what counts.
 */
export const codeAccepted = (ran: { readonly outcome: string; readonly sourcedCodeTaken?: true }) =>
  ran.outcome === "signed-in" || ran.sourcedCodeTaken === true;
