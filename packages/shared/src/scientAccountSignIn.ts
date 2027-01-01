import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type {
  AccountSignIn,
  AccountSignInState,
  AccountsSnapshot,
  AccountSummary,
  AutomaticSignInBlock,
} from "@t3tools/contracts/scient/accounts";
import {
  hujiAccount,
  hujiEmail,
  loginGroups,
  loginTenant,
  loginUserKey,
} from "./scientLoginIdentity.ts";
import { anySiteMatches, siteMatchesUrl } from "./scientSiteMatch.ts";
import { browsingUniversities, membershipKeys } from "./scientUniversityGroups.ts";
import { parseUrl } from "./url.ts";

const LIMITED_PAUSE_MS = 60 * 60 * 1000;
const RETRY_PAUSE_MS = 15 * 60 * 1000;
const FIRST_RETRY_MS = 30 * 60 * 1000;
const LATER_RETRY_MS = 24 * 60 * 60 * 1000;
/** A look that finds the same state again is written this often, to date it without constant writes. */
const LOOK_WRITE_MS = 60 * 60 * 1000;

type SignInFields = Pick<AccountSummary, "signIn"> & Partial<Pick<AccountSummary, "secrets">>;

// The dedicated key exists only while this membership uses HUJI codes. A password
// kept alongside it for ordinary website logins cannot prove or block this method.
const activePassword = ({ secrets }: SignInFields) =>
  secrets?.hujiKey ? undefined : secrets?.password;

/** Where every HUJI service signs in. Its own services may offer only codes, never a password. */
const HUJI_SIGN_IN_ORIGIN = "https://idp.cc.huji.ac.il";

export function hasSavedSignIn(row: Pick<AccountSummary, "details" | "secrets">) {
  const { details, secrets } = row;
  if (details.kind !== "website" || !details.hujiOtp) return secrets.password !== undefined;
  return (
    hujiAccount(details) &&
    !!secrets.hujiPin &&
    !!secrets.hujiKey &&
    (!!secrets.hujiId || /^\d+$/.test(details.username ?? ""))
  );
}

/** A HUJI login Scient signs in with by itself: its code setup saved and proven, and never refused. */
function hujiCodesReady(row: Pick<AccountSummary, "details" | "secrets">) {
  const key = row.secrets.hujiKey;
  return (
    row.details.kind === "website" &&
    row.details.hujiOtp !== undefined &&
    hasSavedSignIn(row) &&
    key?.verifiedAt !== undefined &&
    key.refusedAt === undefined
  );
}

/** Check and unattended work cannot be the first test or a retry of rejected HUJI codes. */
export function hujiSignInBlock(account: SignInFields, newest = account.signIn) {
  const key = account.secrets?.hujiKey;
  if (!key) return;
  if (key.refusedAt || newest?.state === "code-rejected") return "code-rejected" as const;
  if (!key.verifiedAt) return "needs-you" as const;
}

/** What a sign-in attempt leaves besides `signed-in`. A look can also find a limit or `needs-you`. */
const ATTEMPT_STATES: ReadonlySet<AccountSignInState> = new Set([
  "needs-you",
  "password-rejected",
  "code-rejected",
  "limited",
  "failed",
]);

const within = (signIn: AccountSignIn | undefined, ms: number, nowMs: number) =>
  signIn !== undefined && nowMs - Date.parse(signIn.at) < ms;

/** The site said it is limiting automation, within the hour. */
export const siteLimiting = (account: Pick<AccountSummary, "signIn">, nowMs: number) =>
  account.signIn?.state === "limited" && within(account.signIn, LIMITED_PAUSE_MS, nowMs);

/**
 * The site refused what's saved, so nothing should try it again until that changes: a rejected
 * password, or a rejected code while a code secret is saved. Only a new attempt or a save that
 * changes the password or code replaces it; nothing seen on the site does (see `withSignIn`).
 */
export const signInRefused = (account: SignInFields) =>
  account.secrets?.hujiKey?.refusedAt !== undefined ||
  account.signIn?.state === "password-rejected" ||
  // A one-time code the user typed says nothing about what's saved, and nothing here can change it.
  (account.signIn?.state === "code-rejected" &&
    (account.secrets?.totp !== undefined || account.secrets?.hujiKey !== undefined));

/** A password that worked this recently may be refused once without counting against it. */
const DOUBT_WITHIN_MS = 30 * 24 * 60 * 60 * 1000;

type PasswordProof = {
  readonly verifiedAt?: string | undefined;
  readonly doubtedAt?: string | undefined;
};

/**
 * Whether the site's refusal of a saved password counts against it, judged across every copy that
 * holds the same value for the same login (`copies`): a page that said so (`explicit`) counts at
 * once; otherwise a value that worked within 30 days is only doubted the first time, and the next
 * refusal, on any of those copies (one already `doubtedAt`), counts.
 */
export const refusalCounts = (
  copies: ReadonlyArray<PasswordProof | undefined>,
  context: { readonly explicit: boolean; readonly nowMs: number },
) => {
  if (context.explicit || copies.some((copy) => copy?.doubtedAt !== undefined)) return true;
  const worked = copies.flatMap((copy) => (copy?.verifiedAt ? [Date.parse(copy.verifiedAt)] : []));
  return !worked.some((at) => context.nowMs - at < DOUBT_WITHIN_MS);
};

/** Signed in within 15 minutes and needed again: something keeps ending it. */
export const signedInMomentsAgo = (account: Pick<AccountSummary, "signIn">, nowMs: number) =>
  account.signIn?.state === "signed-in" && within(account.signIn, RETRY_PAUSE_MS, nowMs);

/** An attempt that didn't sign in, however long ago: the row offers Sign in again. */
export const signInStopped = (signIn: AccountSignIn | undefined) =>
  signIn !== undefined && ATTEMPT_STATES.has(signIn.state);

/**
 * The person signed this university out themselves. Only their own Sign in (`press`) lifts it:
 * Scient never signs back in by itself, and no look or other attempt replaces it, even one that
 * was under way when they signed out.
 */
export const signedOutOnPurpose = (signIn: AccountSignIn | undefined) =>
  signIn?.state === "signed-out" && signIn.by === "action";

/** A stop that says nothing about what's saved: it lifts by itself after a while. */
const retryable = (account: SignInFields) =>
  account.signIn?.state === "failed" ||
  (account.signIn?.state === "code-rejected" && !signInRefused(account));

/**
 * Whether Scient must not sign in by itself now. A refusal of what's saved, or a refused password
 * (`refusedAt`), waits for a new value; a failure lifts after 30 minutes, then a day after each
 * later one; a limit after its hour; `needs-you` only once someone is there (`attended`). The
 * person's own press always runs.
 */
export const signInHeld = (account: SignInFields, nowMs: number, attended = false) => {
  const { signIn } = account;
  // A refusal from an ordinary password form says nothing about HUJI codes.
  // A refusal attached to the key itself still takes precedence.
  if (account.secrets?.hujiKey && signIn?.state === "password-rejected")
    return account.secrets.hujiKey.refusedAt !== undefined;
  // A password the site refused waits for a new one, whatever its sessions show since.
  if (
    activePassword(account)?.refusedAt !== undefined ||
    activePassword(account)?.silentReturns === 2
  )
    return true;
  if (signInRefused(account)) return true;
  if (!signInStopped(signIn)) return false;
  if (signIn!.state === "limited") return within(signIn, LIMITED_PAUSE_MS, nowMs);
  if (signIn!.state === "needs-you") return !attended;
  return within(signIn, (signIn!.failures ?? 1) > 1 ? LATER_RETRY_MS : FIRST_RETRY_MS, nowMs);
};

/**
 * When a stop's hold on automatic sign-in lifts by itself (`signInHeld`), passed or not: a
 * failure's or a limit's wait. None for a hold that waits for a new value or for the person.
 */
export const signInHoldEnds = (account: SignInFields) => {
  const { signIn } = account;
  if (
    !signIn ||
    !signInStopped(signIn) ||
    activePassword(account)?.refusedAt ||
    activePassword(account)?.silentReturns === 2
  )
    return;
  if (signInRefused(account) || signIn.state === "needs-you") return;
  const wait =
    signIn.state === "limited"
      ? LIMITED_PAUSE_MS
      : (signIn.failures ?? 1) > 1
        ? LATER_RETRY_MS
        : FIRST_RETRY_MS;
  return Date.parse(signIn.at) + wait;
};

/**
 * Whether Scient can sign this login in by itself when a paper needs it, as the engine judges it:
 * proven HUJI setup with no further step, or saved password and second step `none`, or `totp` with its 2FA key still saved, and nothing in the
 * one rule (`automaticSignInBlocks`, unattended) but the login's own tab submit not yet settled,
 * which the person's tab settles. `siteBudget` is the login's unexpired hour (`signInHourOf`).
 */
export const signsInAlone = (
  row: AccountSummary,
  context: {
    readonly rows: ReadonlyArray<AccountSummary>;
    readonly renewAutomatically: boolean | undefined;
    readonly factor: "none" | "totp" | "code" | undefined;
    readonly siteBudget?: "site-failed" | "site-busy" | undefined;
    readonly nowMs: number;
  },
) => {
  if (
    row.details.kind !== "website" ||
    !hasSavedSignIn(row) ||
    (row.details.hujiOtp
      ? !row.secrets.hujiKey?.verifiedAt || context.factor !== "none"
      : context.factor !== "none" && !(context.factor === "totp" && row.secrets.totp))
  )
    return false;
  const rows = context.rows.some(({ accountId }) => accountId === row.accountId)
    ? context.rows
    : [...context.rows, row];
  return automaticSignInBlocks({
    account: row,
    ...loginSignIn(rows, row),
    renewAutomatically: context.renewAutomatically !== false,
    caller: "unattended",
    nowMs: context.nowMs,
    siteBudget: context.siteBudget,
  }).every((block) => block === "site-busy");
};

/** The login's hour as the snapshot names it (`AccountsSnapshot.signInHours`), while it lasts. */
export const signInHourOf = (
  hours: AccountsSnapshot["signInHours"],
  accountId: AccountSummary["accountId"],
  nowMs: number,
) => hours?.find((hour) => hour.accountId === accountId && Date.parse(hour.until) > nowMs);

type RestoreContext = Pick<
  AccountsSnapshot,
  "accounts" | "renewAutomatically" | "signInFactors" | "signInHours"
>;

/**
 * A session that isn't open and Scient may open again with nobody there (`signsInAlone`). Not a
 * login that is Off: this is Scient's own upkeep, which leaves those alone.
 */
export const restoresAlone = (row: AccountSummary, snapshot: RestoreContext, nowMs: number) =>
  row.signIn?.state !== "signed-in" &&
  row.controls.access !== "off" &&
  signsInAlone(row, {
    rows: snapshot.accounts,
    renewAutomatically: snapshot.renewAutomatically,
    factor: snapshot.signInFactors?.[row.accountId],
    siteBudget: signInHourOf(snapshot.signInHours, row.accountId, nowMs)?.block,
    nowMs,
  });

/**
 * The universities a journal article opened in this profile can come in through: signed in, or
 * signed out and Scient can sign back in alone first.
 */
export const articleUniversities = (
  snapshot: RestoreContext & Pick<AccountsSnapshot, "profiles">,
  profileId: string,
  nowMs: number,
) =>
  browsingUniversities(snapshot.accounts, snapshot.profiles ?? [], profileId, (row) =>
    restoresAlone(row, snapshot, nowMs),
  );

/** True while Scient must not sign in by itself: held, or signed in moments ago. */
export const automaticSignInOnHold = (account: SignInFields, nowMs: number, attended = false) =>
  signInHeld(account, nowMs, attended) || signedInMomentsAgo(account, nowMs);

/**
 * Who would sign in with nobody pressing Sign in: autofill in the person's own tab, an agent in a
 * chat they have open (`attended`), or Scient with nobody watching (renewal, scheduled runs,
 * papers, connectors, unattended agents).
 */
export type AutomaticSignInCaller = "tab" | "attended" | "unattended";

/** The row as its login stands: its own saved values, with the newest sign-in among its copies. */
const asLogin = (account: SignInFields, newest: AccountSignIn | undefined): SignInFields => ({
  ...(newest === undefined ? {} : { signIn: newest }),
  ...(account.secrets === undefined ? {} : { secrets: account.secrets }),
});

/**
 * Whether what the site said last holds every sign-in by itself for the login: `signInHeld` on the
 * newest sign-in among its copies (`loginSignIn`), with this row's saved values. A stop on one copy
 * holds them all; a newer success on any copy lifts an older stop.
 */
export const loginHeld = (
  account: SignInFields,
  newest: AccountSignIn | undefined,
  nowMs: number,
  attended = false,
) => signInHeld(asLogin(account, newest), nowMs, attended);

/**
 * Every reason Scient may not sign in to a login by itself now (none: it may). Tab autofill's
 * submit, agents, scheduled runs and renewal all ask here; the person's own Sign in never does.
 * `newest` is the newest sign-in among the login's copies (`loginSignIn`).
 */
export function automaticSignInBlocks(input: {
  readonly account: SignInFields;
  readonly newest: AccountSignIn | undefined;
  /** A copy of the login says a new sign-in there ends the other session. */
  readonly oneSession: boolean;
  readonly renewAutomatically: boolean;
  readonly caller: AutomaticSignInCaller;
  readonly nowMs: number;
  /** On the login's registrable domain within the hour: a failed sign-in, or one not settled. */
  readonly siteBudget?: "site-failed" | "site-busy" | undefined;
}): ReadonlyArray<AutomaticSignInBlock> {
  const { account, newest, caller, nowMs } = input;
  const login = asLogin(account, newest);
  const blocks: AutomaticSignInBlock[] = [];
  // Tab autofill submits the ordinary password even if the university uses codes.
  const key = account.secrets?.hujiKey;
  if (
    caller === "tab" &&
    key &&
    (newest?.state === "password-rejected" || account.secrets?.password?.refusedAt)
  )
    blocks.push("password-rejected");
  else if (caller === "tab" && key && account.secrets?.password?.silentReturns === 2)
    blocks.push("needs-you");
  else if (loginHeld(account, newest, nowMs, caller !== "unattended"))
    blocks.push(
      account.secrets?.hujiKey?.refusedAt
        ? "code-rejected"
        : activePassword(account)?.refusedAt !== undefined || newest?.state === "password-rejected"
          ? "password-rejected"
          : activePassword(account)?.silentReturns === 2
            ? "needs-you"
            : newest?.state === "code-rejected" && signInRefused(login)
              ? "code-rejected"
              : newest?.state === "limited" || newest?.state === "needs-you"
                ? newest.state
                : "failed",
    );
  else if (caller === "unattended") {
    const block = hujiSignInBlock(account, newest);
    if (block) blocks.push(block);
  }
  // Someone at the tab or in the chat may still be using the session another sign-in would end;
  // an agent there asks them itself.
  if (input.oneSession && caller !== "attended") blocks.push("one-session");
  if (signedOutOnPurpose(account.signIn)) blocks.push("signed-out");
  if (!input.renewAutomatically) blocks.push("renewal-off");
  if (input.siteBudget !== undefined && caller !== "attended") blocks.push(input.siteBudget);
  return blocks;
}

type LoginSignIn = { newest: AccountSignIn | undefined; oneSession: boolean };

/**
 * One pass over `rows`: each login's key (`attemptKeys`), and `of` an account gives its copies'
 * newest sign-in and whether any keeps one session.
 */
export function loginIndex(rows: ReadonlyArray<AccountSummary>) {
  const keyOf = attemptKeys(rows);
  const logins = new Map<string, LoginSignIn>();
  for (const row of rows) {
    const key = keyOf(row);
    const login = logins.get(key) ?? { newest: undefined, oneSession: false };
    if (row.signIn && (login.newest === undefined || row.signIn.at > login.newest.at))
      login.newest = row.signIn;
    if (row.details.kind === "website" && row.details.oneSession) login.oneSession = true;
    logins.set(key, login);
  }
  const of = (account: Pick<AccountSummary, "accountId" | "details">): LoginSignIn => {
    const login = logins.get(keyOf(account));
    return { newest: login?.newest, oneSession: login?.oneSession ?? false };
  };
  return { keyOf, of };
}

/** The newest sign-in among `account`'s copies, and whether any keeps one session. */
export function loginSignIn(rows: ReadonlyArray<AccountSummary>, account: AccountSummary) {
  return loginIndex(rows).of(account);
}

type SignInRow = Pick<AccountSummary, "accountId" | "details" | "secrets" | "lastUsedAt">;

/**
 * The website sign-ins for a page, in one order: this profile's first, then those matching the
 * page's exact origin, then the most recently used.
 */
export function matchingSignIns<A extends SignInRow>(
  accounts: ReadonlyArray<A>,
  url: string,
  profileId: string,
) {
  const sameProfile = ({ details }: A) =>
    "profileId" in details && details.profileId === profileId ? 1 : 0;
  const exact = ({ details }: A) =>
    "sites" in details &&
    details.sites.some((site) => site.startsWith("https://") && siteMatchesUrl(site, url))
      ? 1
      : 0;
  return accounts
    .filter(({ details }) => details.kind === "website" && anySiteMatches(details.sites, url))
    .sort(
      (a, b) =>
        sameProfile(b) - sameProfile(a) ||
        exact(b) - exact(a) ||
        (b.lastUsedAt ?? "").localeCompare(a.lastUsedAt ?? "") ||
        a.accountId.localeCompare(b.accountId),
    );
}

/** Of a page's rows, the profile's, else those of no profile, else another profile's sole one. */
function forProfile<A extends SignInRow>(fitting: ReadonlyArray<A>, profileId: string) {
  const inProfile = (id: string | undefined) =>
    fitting.filter(
      ({ details }) => ("profileId" in details ? details.profileId : undefined) === id,
    );
  const own = inProfile(profileId);
  if (own.length) return own;
  const shared = inProfile(undefined);
  if (shared.length) return shared;
  return fitting.length === 1 ? fitting : [];
}

/** A site must name the saved login. Two absent names are never evidence of identity. */
export const pageIdentityMatches = (expected: string | undefined, observed: string | undefined) =>
  !!expected?.trim() && !!observed?.trim() && loginUserKey(expected) === loginUserKey(observed);

/**
 * The page names somebody else. Most sites name nobody, and one that knows an email can still show a
 * username, so only two names of the same kind can disagree. Anything less is unknown, not wrong.
 */
export const pageIdentityContradicts = (
  expected: string | undefined,
  observed: string | undefined,
) => {
  const [saved, seen] = [expected?.trim().toLowerCase(), observed?.trim().toLowerCase()];
  return !!saved && !!seen && saved.includes("@") === seen.includes("@") && saved !== seen;
};

/**
 * The saved passwords Scient may type on a page in a profile: that profile's, else those of no
 * profile, else another profile's only when it is the only one for the site, so two people's
 * sign-ins never mix. More than one means the caller has to choose. A login chosen already
 * (`expected`) is the only one offered, and never outside its own profile.
 */
export function signInsForPage<A extends SignInRow>(
  accounts: ReadonlyArray<A>,
  url: string,
  profileId: string,
  {
    expected,
    pageUrl = url,
  }: {
    readonly expected?: AccountSummary["accountId"] | undefined;
    readonly pageUrl?: string;
  } = {},
) {
  const choices = forProfile(
    matchingSignIns(accounts, url, profileId).filter(
      (row) =>
        row.secrets.password !== undefined &&
        (expected === undefined || row.accountId === expected),
    ),
    profileId,
  ).filter(
    ({ details }) =>
      expected === undefined ||
      !("profileId" in details) ||
      details.profileId === undefined ||
      details.profileId === profileId,
  );
  // An SSO redirect can change the path. A different saved tenant's exact sign-in path, though,
  // is evidence against typing here, even when the account was found by the original URL.
  const origin = parseUrl(pageUrl)?.origin;
  const tenant = loginTenant(pageUrl);
  const loginHere = ({ details }: A) =>
    details.kind === "website" && details.loginUrl && parseUrl(details.loginUrl)?.origin === origin
      ? loginTenant(details.loginUrl)
      : undefined;
  if (tenant === "/" || !accounts.some((row) => loginHere(row) === tenant)) return choices;
  return choices.filter((choice) => (loginHere(choice) ?? tenant) === tenant);
}

/** What the person may sign in with on a tab, by the same profile rule: rows with something to type. */
export function signInsForTab<A extends SignInRow>(
  accounts: ReadonlyArray<A>,
  url: string,
  profileId: string,
) {
  return forProfile(
    matchingSignIns(accounts, url, profileId).filter(
      ({ details, secrets }) =>
        details.kind === "website" &&
        (secrets.password !== undefined ||
          (details.username !== undefined && details.origin !== "browser-session")),
    ),
    profileId,
  );
}

/**
 * The HUJI login whose ID fills the person's tab on HUJI's code tabs, any profile, and whether
 * its codes go in too (`codes`). The tab profile's own login, else the only one saved, unless this
 * profile keeps a sign-in there under another username; two people's never mix. Another copy's
 * proven codes only under the same saved username.
 */
export function hujiTabLogin(rows: ReadonlyArray<AccountSummary>, profileId: string) {
  const here = matchingSignIns(rows, HUJI_SIGN_IN_ORIGIN, profileId);
  const huji = here.filter(({ details }) => hujiAccount(details));
  const userOf = ({ details }: AccountSummary) =>
    details.kind === "website" && details.username ? loginUserKey(details.username) : undefined;
  const inProfile = ({ details }: AccountSummary) =>
    details.kind === "website" && (details.profileId ?? DEFAULT_BROWSER_PROFILE_ID) === profileId;
  /** The one person `list` saves, by a username all its rows share, or its single row. */
  const one = (list: ReadonlyArray<AccountSummary>) => {
    if (list.length <= 1) return list[0];
    const user = userOf(list[0]!);
    return user !== undefined && list.every((row) => userOf(row) === user)
      ? (list.find(hujiCodesReady) ?? list[0])
      : undefined;
  };
  const own = huji.filter(inProfile);
  const chosen = one(own.length > 0 ? own : huji);
  if (chosen === undefined || chosen.details.kind !== "website") return undefined;
  const user = userOf(chosen);
  // Another profile's login, where this one signs in to HUJI as somebody else: that person's.
  if (
    own.length === 0 &&
    here.some((row) => inProfile(row) && userOf(row) !== undefined && userOf(row) !== user)
  )
    return undefined;
  const account = hujiCodesReady(chosen)
    ? chosen
    : (huji.find((row) => user !== undefined && userOf(row) === user && hujiCodesReady(row)) ??
      chosen);
  const { username } = chosen.details;
  return {
    account,
    codes: hujiCodesReady(account),
    email: hujiEmail(username) ? username : undefined,
  };
}

/** Each choice's label: its username, with where it signs in when two choices share one. */
export function signInChoiceLabels(
  choices: ReadonlyArray<Pick<SignInRow, "accountId" | "details">>,
) {
  const name = ({ details }: (typeof choices)[number]) =>
    (details.kind === "website" ? details.username : undefined) ?? "";
  const place = ({ details }: (typeof choices)[number]) => {
    if (details.kind !== "website") return "";
    const address = parseUrl(details.loginUrl ?? "");
    if (address) return `${address.host}${address.pathname === "/" ? "" : address.pathname}`;
    const site = details.sites[0] ?? "";
    return parseUrl(site.includes("://") ? site : `https://${site}`)?.host ?? site;
  };
  return new Map(
    choices.map((choice) => {
      const shared = choices.filter((other) => name(other) === name(choice)).length > 1;
      const label = [name(choice), shared ? place(choice) : ""].filter(Boolean).join(" · ");
      return [choice.accountId, label] as const;
    }),
  );
}

const originOf = (url: string) => parseUrl(url)?.origin ?? url;

type WebsiteRow = Extract<SignInRow["details"], { kind: "website" }>;

/** Where a row that is not a login signs in, and who. */
function siteAttemptKey(details: WebsiteRow, username: string) {
  const learned = details.sites.find((site) => site.startsWith("https://"));
  return `${originOf(details.loginUrl ?? learned ?? `https://${details.sites[0] ?? ""}`)}|${username}`;
}

/**
 * One real site and identity, for one attempt at a time and one fallback a day: a university's
 * rows, and any login copied beside them, their membership (`membershipKeys`); a login's copies
 * their group's (the login identity); any other row its site and username, compared as logins
 * compare them (`loginUserKey`).
 */
export function attemptKeys(rows: ReadonlyArray<AccountSummary>) {
  const memberships = membershipKeys(rows);
  const groupOf = new Map(memberships);
  for (const group of loginGroups(rows)) {
    // A login copied beside a university row signs in as that membership.
    const key =
      group.map((row) => memberships.get(row.accountId)).find(Boolean) ??
      `login|${group.map((row) => row.accountId).sort()[0]}`;
    for (const row of group) groupOf.set(row.accountId, key);
  }
  return ({ accountId, details }: Pick<SignInRow, "accountId" | "details">) =>
    groupOf.get(accountId) ??
    (details.kind === "website"
      ? siteAttemptKey(details, loginUserKey(details.username))
      : accountId);
}

/**
 * The one way an account's sign-in state changes: after a finished sign-in (`attempt`, written
 * `by: "action"` with a new `at` every time; `press` when the person signed in themselves) or a
 * look at the site (`look`, which writes nothing when it finds the same state within the hour).
 * Returns `summary` itself when nothing changes.
 */
export const withSignIn = (
  summary: AccountSummary,
  next: AccountSignIn,
  nowMs: number,
  source: "attempt" | "press" | "look",
): AccountSummary => {
  if (source !== "press" && signedOutOnPurpose(summary.signIn)) return summary;
  // A refusal outlasts every look, a working session included: none says the saved password works.
  if (source === "look" && signInRefused(summary)) return summary;
  // Only a working session seen replaces a hold by a look; nothing else seen is a user action.
  if (source === "look" && next.state !== "signed-in" && signInStopped(summary.signIn))
    return summary;
  // While the site is limiting, only a session seen working, or a refusal, replaces the limit.
  if (
    next.state !== "signed-in" &&
    !signInRefused({ secrets: summary.secrets, signIn: next }) &&
    siteLimiting(summary, nowMs)
  )
    return summary;
  // Ended moments after signing in: saying only "signed out" would lift the hold on signing back in.
  const state =
    next.state === "signed-out" && signedInMomentsAgo(summary, nowMs) ? "needs-you" : next.state;
  if (
    source === "look" &&
    summary.signIn?.state === state &&
    summary.signIn.unreachable === next.unreachable &&
    within(summary.signIn, LOOK_WRITE_MS, nowMs)
  )
    return summary;
  // Failures in a row space out their retries; anything else starts the count again.
  const failures =
    source !== "look" && retryable({ secrets: summary.secrets, signIn: { ...next, state } })
      ? (summary.signIn && retryable(summary) ? (summary.signIn.failures ?? 1) : 0) + 1
      : undefined;
  const { failures: _failures, ...seen } = next;
  return {
    ...summary,
    signIn: {
      ...seen,
      state,
      by: source === "look" ? "look" : "action",
      ...(failures === undefined ? {} : { failures }),
    },
  };
};
