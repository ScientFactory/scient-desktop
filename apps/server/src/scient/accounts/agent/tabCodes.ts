// oxlint-disable effecttsgo/node-builtin-import -- Opaque attempt ids use the operating system CSPRNG.
import * as NodeCrypto from "node:crypto";
import {
  BrowserProfileId,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import type {
  AccountSummary,
  AccountTabCodeInput,
  AutomaticSignInBlock,
} from "@t3tools/contracts/scient/accounts";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import {
  attemptKeys,
  automaticSignInBlocks,
  loginSignIn,
  signInsForTab,
} from "@t3tools/shared/scientAccountSignIn";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { siteLimiting } from "../AccountDecisions.ts";
import { AccountsService } from "../AccountsService.ts";
import { SignInDetection, signInDetectionScript } from "../signIn/detection.ts";
import { signIn, type SignInOptions } from "../signIn/engine.ts";
import { historyClear } from "../signIn/privateHistory.ts";
import { previewInvoker } from "./broker.ts";
import { observeCodeAttempt } from "./codeAttempt.ts";
import { signInCodes } from "./signInCodes.ts";

/** A code step in the person's own tab waits this long, about as long as a sent code lasts. */
const TAB_CODE_WAIT = { waitMs: 10 * 60_000, lookGapMs: 2_000, learnOrigins: false };

const decodeDetection = Schema.decodeUnknownOption(SignInDetection);

/**
 * The person's choices in the one rule for automatic sign-ins: one session, signed out on purpose,
 * renewal off. A resumed step skips the site's answer and the hour; their submit began this one.
 */
const PERSON_CHOICES: ReadonlySet<AutomaticSignInBlock> = new Set([
  "one-session",
  "signed-out",
  "renewal-off",
]);

/**
 * `codes` whose certain code goes in by itself only while the one rule (`automaticSignInBlocks`,
 * caller `tab`) allows it, asked when one is found; otherwise it stays offered for the person's
 * click, which always types it.
 */
export const heldUnderOneRule = (
  codes: NonNullable<SignInOptions["codes"]>,
  accounts: AccountsService["Service"],
  accountId: AccountSummary["accountId"],
): NonNullable<SignInOptions["codes"]> => {
  const mayType = Effect.gen(function* () {
    const { accounts: rows } = yield* accounts.snapshot;
    const row = rows.find((candidate) => candidate.accountId === accountId);
    if (!row) return false;
    return automaticSignInBlocks({
      account: row,
      ...loginSignIn(rows, row),
      renewAutomatically: yield* accounts.renewAutomatically,
      caller: "tab",
      nowMs: yield* Clock.currentTimeMillis,
    }).every((block) => !PERSON_CHOICES.has(block));
  });
  return {
    ...codes,
    look: (look) =>
      codes.look(look).pipe(
        Effect.filterOrElse(
          (found) => found.automatic === undefined,
          (found) =>
            mayType.pipe(
              Effect.orElseSucceed(() => false),
              Effect.map((may) => (may ? found : { ...found, automatic: undefined })),
            ),
        ),
      ),
  };
};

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
  // Signing in again where a code went in before: the browser names no address until it is clear.
  if (!(yield* historyClear(input.tabId))) return undefined;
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
  const observation = yield* observeCodeAttempt("manual_tab", codes.codes);
  const ran = yield* signIn(session, account, {}, input.tabId, {
    observeCode: observation.observe,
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
          codes: heldUnderOneRule(codes.codes, accounts, account.accountId),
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
    Effect.onExit((exit) => observation.finish(exit)),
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
