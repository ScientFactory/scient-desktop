/**
 * Website and university sign-ins, and API keys, as credentials, diffed from Accounts' snapshots.
 * The code acting on a row names itself (`withAccountSignal`) around the writes it causes, since a
 * snapshot alone can't tell a renewal's look from a Check.
 */
import type {
  AccountHandoff,
  AccountKeyUse,
  AccountNeedsYou,
  AccountSignIn,
  AccountSignInOutcome,
  AccountsSnapshot,
  AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { signedOutOnPurpose } from "@t3tools/shared/scientAccountSignIn";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { SignInCaller } from "../scient/accounts/agent/guardedSignIn.ts";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import { keyNeedId } from "../scient/accounts/needsYou.ts";
import { isCodeNotice } from "../scient/accounts/signInCodes.ts";
import {
  MANAGED_DEVICE_MESSAGE,
  SIGN_IN_CHOOSE_ACCOUNT,
  SIGN_IN_MISSING_DETAILS,
  SIGN_IN_NETWORK_LIMITED,
  SIGN_IN_OFF_SITE,
  SIGN_IN_PASSWORD_RETURNED,
  SIGN_IN_TOO_LONG,
  SIGN_IN_UNCONFIRMED,
} from "../scient/accounts/signIn/decision.ts";
import { forkParked } from "../serverActivation.ts";
import {
  CredentialAnalytics,
  type Credential,
  type CredentialBrokenState,
  type CredentialDetector,
  type CredentialEvents,
  type CredentialRestoredVia,
  type CredentialState,
  type RenewalStop,
} from "./CredentialAnalytics.ts";

type NeedsYouFields = CredentialEvents["credential.needs_you"];
type RenewalFields = CredentialEvents["credential.renewal"];

/** Who is acting on a row, for the transitions its writes cause. */
export interface AccountSignal {
  readonly detectedBy?: CredentialDetector;
  readonly via?: CredentialRestoredVia;
  readonly raisedBy?: NeedsYouFields["raisedBy"];
  /** How the code clearing this Needs you entry ended it. */
  readonly needEnd?: NeedEnd;
}

/** Answered by the step it asked for, dismissed by the person, or withdrawn by Scient. */
export type NeedEnd = Extract<NeedsYouFields["outcome"], "answered" | "dismissed" | "expired">;

/** The credential a row is, by its local id and its first site; rows of other kinds are none. */
export function accountCredential(
  account: Pick<AccountSummary, "accountId" | "details">,
): Credential | undefined {
  const { details } = account;
  if (details.kind === "website")
    return {
      kind: universityDetails(details) ? "university" : "website",
      id: account.accountId,
      site: details.sites[0],
    };
  if (details.kind === "api-key")
    return { kind: "api_key", id: account.accountId, site: details.sites[0] };
  return undefined;
}

// Module state: the acting code and the observer share no service, only this process.
const signals = new Map<string, Array<{ readonly signal: AccountSignal; until: number }>>();
/** How long a signal still names the writes it caused after its work ended. */
const SIGNAL_GRACE_MS = 10_000;
const MAX_SIGNAL_KEYS = 256;

const withSignal =
  (key: string, signal: AccountSignal) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          if (signals.size > MAX_SIGNAL_KEYS)
            for (const [stale, list] of signals)
              if (list.every((entry) => entry.until < now)) signals.delete(stale);
          const entry = { signal, until: Number.POSITIVE_INFINITY };
          signals.set(key, [...(signals.get(key) ?? []), entry]);
          return entry;
        }),
      ),
      () => effect,
      (entry) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            entry.until = now + SIGNAL_GRACE_MS;
          }),
        ),
    );

/** Runs `effect` as `signal`'s work on this row: what its writes change is attributed to it. */
export const withAccountSignal = (accountId: string, signal: AccountSignal) =>
  withSignal(`account:${accountId}`, signal);

/** Runs `effect` as what ends this Needs you entry: what its clearing says about it. */
export const withNeedEnded = (needId: string, needEnd: NeedEnd) =>
  withSignal(`need:${needId}`, { needEnd });

/**
 * What the signals on `key` still running or in their grace say, the newest's word first: a
 * sign-in's own confirming look names the detector, the sign-in around it who restored it.
 */
function readSignal(key: string, now: number): AccountSignal | undefined {
  const list = signals.get(key);
  if (list === undefined) return undefined;
  const live = list.filter((entry) => entry.until >= now);
  if (live.length === 0) signals.delete(key);
  else if (live.length !== list.length) signals.set(key, live);
  return live.length === 0 ? undefined : Object.assign({}, ...live.map(({ signal }) => signal));
}

/** What a sign-in's caller is to the credential's transitions and to its Needs you entries. */
export function signInSignal(caller: SignInCaller): AccountSignal {
  switch (caller.kind) {
    case "person":
    case "check":
      return { via: "person", raisedBy: "person", detectedBy: "account_check" };
    case "agent":
    case "page":
      return { via: "agent", raisedBy: "agent", detectedBy: "page" };
    case "paper":
      return caller.requester.threadId === undefined
        ? { via: "person", raisedBy: "person", detectedBy: "page" }
        : { via: "agent", raisedBy: "agent", detectedBy: "page" };
    case "connector":
      return { via: "renewal", raisedBy: "connector", detectedBy: "connector_call" };
    case "renewal":
      return caller.task === undefined
        ? { via: "renewal", raisedBy: "renewal", detectedBy: "renewal" }
        : { via: "renewal", raisedBy: "scheduled_task", detectedBy: "scheduled_check" };
  }
}

/** What noticed a key refused: a connector's call, else the request of the work using it. */
export const keyUseSignal = (use: Pick<AccountKeyUse, "kind">): AccountSignal => ({
  detectedBy:
    use.kind === "connector" || use.kind === "plugin" || use.kind === "local-connector"
      ? "connector_call"
      : "turn_failure",
});

/** What started a sign-in attempt. A connector's runs inside an agent's call. */
export function renewalTrigger(caller: SignInCaller): RenewalFields["trigger"] {
  switch (caller.kind) {
    case "person":
    case "check":
      return "person";
    case "page":
      return "tab_autofill";
    case "agent":
    case "connector":
      return "agent";
    case "paper":
      return caller.requester.threadId === undefined ? "person" : "agent";
    case "renewal":
      return caller.task === undefined ? "background" : "scheduled";
  }
}

/** A row's kind as analytics names it; a university login is a website row with its details. */
export function accountKind(
  details: AccountSummary["details"],
): "website" | "university" | "api_key" | "database" {
  if (details.kind === "api-key") return "api_key";
  if (details.kind === "database") return "database";
  return universityDetails(details) ? "university" : "website";
}

/** Whether a row's sign-in last worked, so uses of broken sign-ins can be counted. */
export function signInHealth(
  signIn: AccountSignIn | undefined,
): "working" | "broken" | "signed_out" | "unknown" {
  switch (signIn?.state) {
    case "signed-in":
      return "working";
    case "signed-out":
      return "signed_out";
    case "password-rejected":
    case "code-rejected":
    case "needs-you":
    case "limited":
    case "failed":
      return "broken";
    default:
      return "unknown";
  }
}

/** `accounts.save`'s facts: the row's kind, and whether it is new, edited or a phone's key repair. */
export function accountSaveFacts(input: {
  readonly accountId?: string | undefined;
  readonly keyRepair?: unknown;
  readonly details: AccountSummary["details"];
}) {
  return {
    variant:
      input.keyRepair !== undefined
        ? "repair"
        : input.accountId === undefined
          ? "create"
          : "update",
    accountKind: accountKind(input.details),
  } as const;
}

/** Why an attempt stopped, when its message says more than its outcome. */
export type AttemptCause = "blocked_by_policy" | "site_changed" | "unreachable";

/** How a sign-in attempt ended, as one closed outcome. */
export function renewalOutcome(
  outcome: AccountSignInOutcome,
  factor: Pick<AccountHandoff, "kind"> | undefined,
  cause: AttemptCause | undefined,
): RenewalFields["outcome"] {
  switch (outcome) {
    case "signed-in":
      return "ok";
    case "password-rejected":
      return "wrong_password";
    case "code-rejected":
      return "code_rejected";
    case "limited":
      return "limited";
    case "needs-user":
      return (
        cause ??
        (factor?.kind === "code" || factor?.kind === "push" || factor?.kind === "passkey"
          ? "needs_2fa"
          : "failed")
      );
    case "failed":
      return cause ?? "failed";
  }
}

const STOP_MESSAGES: ReadonlyMap<string, RenewalStop> = new Map([
  [MANAGED_DEVICE_MESSAGE, "managed_device"],
  [SIGN_IN_NETWORK_LIMITED, "network_limited"],
  [SIGN_IN_OFF_SITE, "off_site"],
  [SIGN_IN_CHOOSE_ACCOUNT, "choose_account"],
  [SIGN_IN_UNCONFIRMED, "unconfirmed"],
  [SIGN_IN_MISSING_DETAILS, "missing_details"],
  [SIGN_IN_PASSWORD_RETURNED, "password_returned"],
  ["Scient already sent the saved password once in this sign-in.", "password_sent_once"],
  [SIGN_IN_TOO_LONG, "too_many_steps"],
  ["The user cancelled the sign-in.", "cancelled"],
  ["Scient couldn't tell you a code was coming, so it stopped signing in.", "could_not_notify"],
  ["The browser sign-in could not be completed.", "browser_error"],
]);

/**
 * Where an attempt that ended `failed` stopped, read from its fixed message or the factor it met.
 * The message itself never leaves the computer.
 */
export function renewalStop(
  factor: Pick<AccountHandoff, "kind"> | undefined,
  message: string | undefined,
): RenewalStop {
  if (factor?.kind === "captcha") return "captcha";
  if (message === undefined) return factor === undefined ? "other" : "needs_person";
  const known = STOP_MESSAGES.get(message);
  if (known !== undefined) return known;
  if (message.startsWith("The page shows another account")) return "wrong_account";
  if (message.startsWith("You signed out of ")) return "signed_out_here";
  if (message === "It needs you." || message === "It needs a code.") return "needs_person";
  return "other";
}

/** The second factor an attempt met, the source of the code that answered it first. */
export function renewalTwoFactor(seen: {
  readonly delivered: "messages" | "whatsapp" | "mail" | "code" | undefined;
  readonly typedKey: boolean;
  readonly factor: Pick<AccountHandoff, "kind" | "via"> | undefined;
  readonly metCode: boolean;
  readonly sawCodeBox: boolean;
  readonly signedIn: boolean;
}): RenewalFields["twoFactor"] {
  if (seen.delivered !== undefined) return seen.delivered;
  if (seen.typedKey) return "totp";
  switch (seen.factor?.kind) {
    case "code":
      return seen.factor.via === "text" ? "messages" : "code";
    case "push":
      return "push";
    case "passkey":
      return "passkey";
  }
  if (seen.metCode) return seen.sawCodeBox ? "code" : "push";
  return seen.signedIn ? "none" : undefined;
}

export type AccountCredentialAction =
  | {
      readonly type: "signedIn";
      readonly credential: Credential;
      readonly via: CredentialRestoredVia;
    }
  | { readonly type: "working"; readonly credential: Credential }
  | {
      readonly type: "broke";
      readonly credential: Credential;
      readonly detectedBy: CredentialDetector;
      readonly state: CredentialBrokenState;
    }
  | { readonly type: "forget"; readonly credential: Credential }
  | { readonly type: "needsYou"; readonly credential: Credential; readonly fields: NeedsYouFields };

type Decisive = "working" | "broken";

const decisiveOf = (signIn: AccountSignIn | undefined): Decisive | undefined =>
  signIn === undefined || signIn.state === "unknown"
    ? undefined
    : signIn.state === "signed-in"
      ? "working"
      : "broken";

function brokenState(signIn: AccountSignIn): CredentialBrokenState {
  switch (signIn.state) {
    case "signed-out":
      return "signed_out";
    case "password-rejected":
    case "code-rejected":
      return "rejected";
    case "needs-you":
      // A look finds `needs-you` only for a session that keeps ending.
      return signIn.by === "look" ? "expired" : "needs_2fa";
    case "limited":
      return "limited";
    default:
      return "unknown";
  }
}

const CONNECTOR_NEED = "connector:";

function needCredential(
  need: AccountNeedsYou,
  rows: ReadonlyMap<string, AccountSummary>,
): Credential | undefined {
  if (need.needId.startsWith(CONNECTOR_NEED))
    return { kind: "connector", id: need.needId.slice(CONNECTOR_NEED.length) };
  const row = need.accountId === undefined ? undefined : rows.get(need.accountId);
  return row === undefined ? undefined : accountCredential(row);
}

function needReason(need: AccountNeedsYou): NeedsYouFields["reason"] {
  if (need.needId.startsWith(CONNECTOR_NEED))
    return need.detail === "Key missing" ? "secret" : "sign_in";
  if (need.action === "allow") return "approval";
  if (need.action === "save" || need.needId === keyNeedId(need.accountId ?? "")) return "secret";
  if (need.needId === `sign-in:${need.accountId}`)
    return isCodeNotice(need.detail) ? "code" : "sign_in";
  return "other";
}

/**
 * The diff of one snapshot against the last: the first snapshot is the baseline and reports
 * nothing, nor the end of a Needs you entry it held. Only a row's decisive states count: a look
 * that couldn't tell neither ends nor starts a broken spell. Snapshots are sampled (the changes
 * stream keeps only the latest), so an entry raised and cleared between two is never seen.
 */
export function createAccountCredentialObserver() {
  let started = false;
  const rows = new Map<
    string,
    {
      readonly credential: Credential;
      readonly signIn: AccountSignIn | undefined;
      readonly decisive: Decisive | undefined;
    }
  >();
  const needs = new Map<
    string,
    {
      readonly credential: Credential;
      readonly accountId: string | undefined;
      readonly reason: NeedsYouFields["reason"];
      readonly raisedBy: NeedsYouFields["raisedBy"];
      readonly since: string;
      /** Listed in the first snapshot: its raise was never sent, so neither is its end. */
      readonly baseline: boolean;
    }
  >();

  return {
    observe(
      snapshot: AccountsSnapshot,
      now: number,
      signalOf: (key: string) => AccountSignal | undefined,
    ): ReadonlyArray<AccountCredentialAction> {
      const baseline = !started;
      started = true;
      const actions: AccountCredentialAction[] = [];
      const byId = new Map(snapshot.accounts.map((row) => [row.accountId as string, row]));
      const attempting = new Set((snapshot.attempts ?? []).map((attempt) => attempt.accountId));

      for (const row of snapshot.accounts) {
        const credential = accountCredential(row);
        if (credential === undefined) continue;
        const seen = rows.get(row.accountId);
        const { signIn } = row;
        // A key's row has a sign-in once a use worked or was refused: never used, it is neither.
        const key = credential.kind === "api_key";
        // The person's own sign-out ends the credential rather than breaking it.
        const ended = signedOutOnPurpose(signIn);
        const decisive = ended ? undefined : (decisiveOf(signIn) ?? seen?.decisive);
        rows.set(row.accountId, { credential, signIn, decisive });
        const before = seen?.signIn;
        if (
          baseline ||
          signIn === undefined ||
          (before?.state === signIn.state && before.at === signIn.at && before.by === signIn.by)
        )
          continue;
        if (ended) {
          actions.push({ type: "forget", credential });
          continue;
        }
        const signal = signalOf(`account:${row.accountId}`);
        if (signIn.state === "signed-in") {
          if (signIn.by === "action")
            actions.push({ type: "signedIn", credential, via: signal?.via ?? "unknown" });
          // A sign-in's own confirming look: its outcome says who restored it.
          else if (!attempting.has(row.accountId)) actions.push({ type: "working", credential });
        } else if (decisive === "broken" && seen?.decisive === "working")
          actions.push({
            type: "broke",
            credential,
            detectedBy: signal?.detectedBy ?? (signIn.by === "action" ? "page" : "account_check"),
            // A key is `failed` only when the service refused it.
            state: key ? "rejected" : brokenState(signIn),
          });
      }
      // A row in its Undo hour may come back: it is forgotten once that hour ends.
      const undoable = new Set((snapshot.removed ?? []).map((entry) => entry.accountId as string));
      for (const [accountId, seen] of rows)
        if (!byId.has(accountId) && !undoable.has(accountId)) {
          rows.delete(accountId);
          if (!baseline) actions.push({ type: "forget", credential: seen.credential });
        }

      const listed = new Map((snapshot.needsYou ?? []).map((need) => [need.needId, need]));
      for (const need of listed.values()) {
        if (needs.has(need.needId)) continue;
        const credential = needCredential(need, byId);
        if (credential === undefined) continue;
        const signal =
          need.accountId === undefined ? undefined : signalOf(`account:${need.accountId}`);
        const tracked = {
          credential,
          accountId: need.accountId,
          reason: needReason(need),
          raisedBy:
            signal?.raisedBy ??
            (need.needId.startsWith(CONNECTOR_NEED)
              ? "connector"
              : need.action === "allow"
                ? "agent"
                : "unknown"),
          since: need.since,
          baseline,
        };
        needs.set(need.needId, tracked);
        if (!baseline)
          actions.push({
            type: "needsYou",
            credential,
            fields: { reason: tracked.reason, raisedBy: tracked.raisedBy, outcome: "raised" },
          });
      }
      // A sign-in's entry waits behind its live hand-off, which says the same.
      const handingOff = new Set((snapshot.handoffs ?? []).map((handoff) => handoff.accountId));
      for (const [needId, tracked] of needs) {
        if (listed.has(needId)) continue;
        const row = tracked.accountId === undefined ? undefined : byId.get(tracked.accountId);
        const signIn = needId === `sign-in:${tracked.accountId}`;
        if (signIn && row !== undefined && handingOff.has(row.accountId)) continue;
        needs.delete(needId);
        if (tracked.baseline) continue;
        // The clearing code's word; else a sign-in seen working, or a key no longer refused,
        // answered it, and an entry gone with its row, or for no reason this side can see, was
        // abandoned.
        const answered =
          row !== undefined &&
          (signIn
            ? row.signIn?.state === "signed-in"
            : needId === keyNeedId(row.accountId) && row.signIn?.state !== "failed");
        const outcome: NeedsYouFields["outcome"] =
          signalOf(`need:${needId}`)?.needEnd ?? (answered ? "answered" : "abandoned");
        const since = Date.parse(tracked.since);
        actions.push({
          type: "needsYou",
          credential: tracked.credential,
          fields: {
            reason: tracked.reason,
            raisedBy: tracked.raisedBy,
            outcome,
            ...(Number.isFinite(since) ? { waitMs: Math.max(0, now - since) } : {}),
          },
        });
      }
      return actions;
    },
    /** The rows as the last snapshot showed them; rows imported, copied or never used are left out. */
    states(): ReadonlyArray<CredentialState> {
      return [...rows.values()].flatMap(({ credential, signIn }) =>
        signIn === undefined || signIn.from !== undefined || signedOutOnPurpose(signIn)
          ? []
          : [
              {
                credential,
                working: signIn.state === "signed-in" || signIn.state === "unknown",
              },
            ],
      );
    },
  };
}

const apply = (credentials: CredentialAnalytics["Service"], action: AccountCredentialAction) => {
  switch (action.type) {
    case "signedIn":
      return credentials.signedIn(action.credential, action.via);
    case "working":
      return credentials.working(action.credential);
    case "broke":
      return credentials.broke(action.credential, {
        detectedBy: action.detectedBy,
        state: action.state,
      });
    case "forget":
      return credentials.forget(action.credential);
    case "needsYou":
      return credentials.record("credential.needs_you", action.credential, action.fields);
  }
};

/**
 * Reports each snapshot's changes, in order. The daily inventory reads the last snapshot seen, so
 * it starts with the first: before that, nothing could say which sign-ins are kept.
 */
function accountCredentialObserver(credentials: CredentialAnalytics["Service"]) {
  const observer = createAccountCredentialObserver();
  let counted = false;
  return Effect.fn("AccountCredentialAnalytics.observe")(
    function* (snapshot: AccountsSnapshot) {
      const now = yield* Clock.currentTimeMillis;
      const actions = observer.observe(snapshot, now, (key) => readSignal(key, now));
      if (!counted) {
        counted = true;
        yield* credentials.inventorySource(
          ["website", "university", "api_key"],
          Effect.sync(() => observer.states()),
        );
      }
      for (const action of actions) yield* apply(credentials, action);
    },
    Effect.catchCause((cause) => Effect.logDebug("Account sign-ins were not counted", { cause })),
  );
}

/** Needs `AccountsService`; reports nothing unless the server composed `CredentialAnalytics`. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const credentials = yield* Effect.serviceOption(CredentialAnalytics);
    if (Option.isNone(credentials)) return;
    const accounts = yield* AccountsService;
    const observe = accountCredentialObserver(credentials.value);
    yield* forkParked(accounts.changes.pipe(Stream.runForEach(observe)));
  }),
);
