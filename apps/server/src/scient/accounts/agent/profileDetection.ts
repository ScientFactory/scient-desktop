import { sessionControlsSource } from "../signIn/sessionControls.ts";
import { SITE_LIMITED_TEXT } from "@t3tools/shared/scientSignInPage";
import * as Schema from "effect/Schema";

export const ProfileDetection = Schema.Struct({
  finalUrl: Schema.String,
  title: Schema.String,
  passwordField: Schema.Boolean,
  deniedText: Schema.Boolean,
  signOutLink: Schema.optional(Schema.Boolean),
  signInLink: Schema.optional(Schema.Boolean),
  limited: Schema.optional(Schema.Boolean),
  /** Who the page says is signed in: a site's own tag (GitHub, Overleaf) or Google's account button. */
  identity: Schema.optional(Schema.String),
  /**
   * The HTTP status of the document's load. A page refusing access (Google's "Access required"
   * among them) answers 403 in every language its text may be in.
   */
  status: Schema.optional(Schema.Int),
});
export type ProfileDetection = typeof ProfileDetection.Type;

export const profileDetectionScript = String.raw`(() => {
  const visible = (element) => {
    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 && style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  };
  const { signInLink, signOutLink } = (${sessionControlsSource})(visible);
  const passwords = Array.from(document.querySelectorAll('input[type="password"]')).filter(visible);
  // Google's bar links its account button to the account's sign-out choices, labelled with its address in any language.
  const googleAccount = document.querySelector('a[href*="accounts.google.com/SignOutOptions"][aria-label]')?.getAttribute("aria-label")?.match(/[^\s()<>@]+@[^\s()<>@]+\.[^\s()<>@]+/)?.[0];
  const identity = (document.querySelector('meta[name="user-login"],meta[name="ol-usersEmail"]')?.getAttribute("content") ?? googleAccount)?.trim().slice(0, 256);
  const status = performance.getEntriesByType("navigation")[0]?.responseStatus;
  // A refusal is short: the page, or its main part, alert or dialog among long menus. A long one that
  // mentions a refusal, such as a reference listing "403 Forbidden", is one the person can read.
  const text = document.body?.innerText ?? "";
  const notice = text.length <= 2000 ? text : Array.from(
    document.querySelectorAll('main, [role="main"], dialog[open], [role="dialog"], [role="alertdialog"], [role="alert"]')
  ).filter(visible).map((part) => part.innerText).filter((part) => part.length <= 2000).join("\n");
  return {
    ...(identity ? { identity } : {}),
    ...(Number.isInteger(status) && status > 0 ? { status } : {}),
    limited: new RegExp(${JSON.stringify(SITE_LIMITED_TEXT)}, "i").test(text),
    signInLink, signOutLink,
    finalUrl: location.href,
    title: document.title,
    passwordField: passwords.length === 1 && passwords[0].autocomplete !== "new-password",
    deniedText: /you need access|request access|access denied|permission denied|not authorized|403\s+forbidden/i.test(notice),
  };
})()`;
