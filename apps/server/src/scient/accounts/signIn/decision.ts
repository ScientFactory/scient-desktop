import { anySiteMatches } from "@t3tools/shared/scientSiteMatch";
import type { SignInDetection } from "./detection.ts";

/** Google alone can take seven: account list, address, passkey, options, password, code, trust. */
export const MAX_SIGN_IN_STEPS = 10;
export const SIGN_IN_TOO_LONG = `Sign-in did not finish after ${MAX_SIGN_IN_STEPS} steps.`;
/** Only the person's browser on an enrolled computer gets past a managed-device policy. */
export const MANAGED_DEVICE_MESSAGE =
  "This organization admits the account only from a managed device: sign in in Microsoft Edge on this computer.";
export const MANAGED_DEVICE_STEP = "Sign in in Microsoft Edge";
export const SIGN_IN_PAGE_BROKEN = "The site's sign-in page didn't load. Try again later.";
export const SIGN_IN_PAGE_BLANK = "The sign-in page didn't load. Open it in the browser.";
export const SIGN_IN_LOOPED = "The site kept returning to its first step.";
export const SIGN_IN_NETWORK_LIMITED =
  "The site is limiting access from this network. Try again later.";
export const SIGN_IN_OFF_SITE = "Continue sign-in on an allowed site.";
export const SIGN_IN_CHOOSE_ACCOUNT = "Choose the account in the browser.";
export const SIGN_IN_UNCONFIRMED =
  "Finish sign-in in the browser; its status could not be confirmed.";
export const SIGN_IN_MISSING_DETAILS = "Enter the missing sign-in information in the browser.";
export const SIGN_IN_PASSWORD_RETURNED =
  "Sign-in didn't finish. The site returned to the password form.";

export function decideSignIn(
  page: SignInDetection,
  sites: ReadonlyArray<string>,
  available: {
    username: boolean;
    password: boolean;
    otp: boolean;
    accountName?: string;
    passwordSent?: boolean;
  },
) {
  if (page.broken && !page.signedIn)
    return {
      type: "needs-user",
      kind: undefined,
      message: SIGN_IN_PAGE_BROKEN,
    } as const;
  if (!anySiteMatches(sites, page.origin))
    return {
      type: "needs-user",
      kind: undefined,
      message: SIGN_IN_OFF_SITE,
    } as const;
  if (page.signedIn) return { type: "signed-in" } as const;
  // Blank, it may still load: the person sees it in the browser, not a check to solve.
  if (page.blank)
    return {
      type: "needs-user",
      kind: "other",
      notLoaded: true,
      message: SIGN_IN_PAGE_BLANK,
    } as const;
  if (page.limited)
    return {
      type: "needs-user",
      kind: undefined,
      message: SIGN_IN_NETWORK_LIMITED,
    } as const;
  // Nothing Scient types or waits for gets past it, so it stops here, never in a loop.
  if (page.managedDevice)
    return { type: "needs-user", kind: undefined, message: MANAGED_DEVICE_MESSAGE } as const;
  // Passkeys can't be used in this browser yet, and many accounts offer one first.
  if (page.challenge === "passkey" && page.signInLink && available.password)
    return { type: "fill", fields: [], submit: page.signInLink } as const;
  if (page.challenge)
    return {
      type: "needs-user",
      kind: page.challenge,
      message:
        page.challenge === "captcha"
          ? "Complete the CAPTCHA in the browser."
          : page.challenge === "passkey"
            ? "Use your passkey in the browser."
            : "Approve sign-in on your device.",
    } as const;
  const fields = [
    ...(page.username ? [{ field: "username" as const, selector: page.username }] : []),
    ...(page.password ? [{ field: "password" as const, selector: page.password }] : []),
    ...(page.otp ? [{ field: "otp" as const, selector: page.otp }] : []),
  ];
  const listed = page.accountChoices?.find(
    ({ email }) => email.toLowerCase() === available.accountName?.toLowerCase(),
  );
  if (fields.length === 0 && listed)
    return { type: "fill", fields, submit: listed.selector } as const;
  // A list without the saved account is the person's to choose from, even beside its
  // "Use another account" link: which account to use is theirs to say.
  if (fields.length === 0 && page.accountChoices?.length)
    return {
      type: "needs-user",
      kind: "other",
      choose: "account",
      message: SIGN_IN_CHOOSE_ACCOUNT,
    } as const;
  // "Stay signed in?" has no fields; its Yes button is the whole step.
  if (fields.length === 0 && page.stay) return { type: "fill", fields, submit: page.stay } as const;
  // A site's home page often has only a link to its sign-in page.
  if (fields.length === 0 && page.signInLink)
    return { type: "fill", fields, submit: page.signInLink } as const;
  // "Try another way" leads to the password. After it, the same link belongs to the user's two-step
  // check, and pressing it would use up their attempts.
  if (fields.length === 0 && page.anotherWay && available.password && !available.passwordSent)
    return { type: "fill", fields, submit: page.anotherWay } as const;
  if (fields.length === 0)
    return {
      type: "needs-user",
      kind: "other",
      message: SIGN_IN_UNCONFIRMED,
    } as const;
  if (fields.some(({ field }) => !available[field]))
    return {
      type: "needs-user",
      kind: page.otp && !available.otp ? "code" : "other",
      message: SIGN_IN_MISSING_DETAILS,
    } as const;
  return { type: "fill", fields, submit: page.submit } as const;
}

/** Nothing here to fill or press, so another address may still reach the sign-in. */
export function pageOffersNoSignIn(page: SignInDetection, sites: ReadonlyArray<string>) {
  if (page.broken) return !page.signedIn;
  if (page.signedIn || page.limited || page.challenge) return false;
  if (!anySiteMatches(sites, page.origin)) return false;
  return !(
    page.username ||
    page.password ||
    page.otp ||
    page.stay ||
    page.signInLink ||
    page.anotherWay ||
    page.accountChoices?.length
  );
}

export interface SignInSubmission {
  origin: string;
  fields: ReadonlyArray<"username" | "password" | "otp">;
  otpPeriod: number | undefined;
  /** A code no person chose (found in Messages or Mail, or an agent's): refused, the next one may do. */
  found?: true;
  /** The saved 2FA key's code: only its refusal says anything about what's saved. */
  saved?: true;
  /** The challenge a found code went into: one automatic code per challenge, across resumes. */
  challenge?: string;
  /** A code from the sources the person turned on, rather than a backup, key or agent's code. */
  sourced?: true;
  /** Still with the site, unanswered, when Scient stopped: no code is sent after it. */
  unanswered?: true;
  /** The sign-in link this step pressed (`signInLinkAt`), on a page with nothing to fill. */
  link?: string;
}

/**
 * The sign-in link a step presses, by what it says and the page it is on, without what a redirect
 * adds to the address; nothing for any other step. One page can show one step's link after another.
 */
export const signInLinkAt = (
  page: SignInDetection,
  action: { readonly fields: ReadonlyArray<unknown>; readonly submit: string | null },
) =>
  page.signInLink === undefined || action.fields.length > 0 || action.submit !== page.signInLink
    ? undefined
    : `${page.url?.split(/[?#]/)[0] ?? page.origin} ${page.signInLinkName ?? page.signInLink}`;

/**
 * One sign-in link that keeps leading back to itself, with nothing typed in between. A second press
 * covers a page that was still starting up.
 */
export const signInLinkLoops = (link: string, submissions: ReadonlyArray<SignInSubmission>) =>
  submissions
    .slice(submissions.findLastIndex((entry) => entry.fields.length > 0) + 1)
    .filter((entry) => entry.link === link).length >= 2;

export function decideSignInContinuation(
  page: SignInDetection,
  submissions: ReadonlyArray<SignInSubmission>,
  step: number,
  otpPeriod: number | undefined,
  ownCodeTab = false,
) {
  // A challenge is the user's to finish; it says nothing about the password.
  if (page.challenge) return { type: "continue" } as const;
  const sameOrigin = submissions.filter((entry) => entry.origin === page.origin);
  if (page.password && sameOrigin.some((entry) => entry.fields.includes("password"))) {
    if (!page.refused)
      return {
        type: "password-returned",
        message: SIGN_IN_PASSWORD_RETURNED,
      } as const;
    return {
      type: "password-rejected",
      message:
        "The site did not accept the saved password. Ask the user to check it in Settings → Accounts & secrets.",
    } as const;
  }
  // Going round in circles looks like an attack to a site, and has got a browser restricted.
  if (page.username && sameOrigin.filter((entry) => entry.fields.includes("username")).length >= 2)
    return { type: "failed", message: SIGN_IN_LOOPED } as const;
  // A code the site never answered was neither taken nor refused.
  const codes = sameOrigin.filter(
    (entry) =>
      entry.fields.includes("otp") &&
      (!entry.found || (ownCodeTab && entry.sourced)) &&
      !entry.unanswered,
  );
  if (
    page.otp &&
    codes.length &&
    (codes.length >= 2 ||
      otpPeriod === undefined ||
      otpPeriod <= (codes[0]!.otpPeriod ?? Number.POSITIVE_INFINITY))
  )
    return {
      type: "code-rejected",
      message: "The site did not accept the sign-in code.",
      // A code someone typed or Scient found says nothing about the saved 2FA key.
      saved: codes.at(-1)!.saved === true,
    } as const;
  if (step >= MAX_SIGN_IN_STEPS) return { type: "failed", message: SIGN_IN_TOO_LONG } as const;
  return { type: "continue" } as const;
}
