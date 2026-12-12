import { siteOf } from "./scientSiteMatch.ts";

const CODE_WORDS = /code|otp|passcode|password|verif|one.?time|קוד|סיסמ|אימות/iu;
// Not part of a date, price or phone number, though Google writes its codes as G-123456.
const CODE = /(?<![\d/.:,]|(?<!\bG)-)\d{4,8}(?![\d/.:,-]*\d)/gu;
// Named as the code just before it ("Your code is 2026", "קוד האימות שלך: 2026").
const SAYS_CODE =
  /(?:code|otp|passcode|password|קוד|סיסמ|אימות)\S*[\s:]*(?:(?:is|הוא|שלך)[\s:]*)*$/iu;

/**
 * The sign-in code in a message, whoever it names. A message holding two different codes gives the
 * one it names as the code ("code is 200653. Ref 4471"), marked `ambiguous`: a guess the person
 * confirms, never typed by itself. With none or several named, none: which is which can't be told.
 */
export function codeInText(
  text: string,
): { readonly code: string; readonly ambiguous?: true } | undefined {
  if (!CODE_WORDS.test(text)) return undefined;
  // Every candidate of any length counts: 123456 beside 4821 is two codes (round 6d).
  // A year (1900–2099) is no code, unless the message says it is: "Your code is 2026" (6e).
  const codes = new Set<string>();
  const named = new Set<string>();
  for (const found of text.matchAll(CODE)) {
    const said = SAYS_CODE.test(text.slice(Math.max(0, found.index - 24), found.index));
    if (said) named.add(found[0]);
    if (said || !/^(?:19|20)\d{2}$/u.test(found[0])) codes.add(found[0]);
  }
  if (codes.size === 1) return { code: [...codes][0]! };
  return named.size === 1 ? { code: [...named][0]!, ambiguous: true } : undefined;
}

/**
 * The host a text binds its code to by its last line, in the origin-bound format: `@site #123456`,
 * that site's alone; `@top #123456 @frame`, the frame's inside that page (a card's 3-D Secure box
 * in a shop's checkout), marked `embedded`.
 */
export function originBoundCode(text: string) {
  const last = text.trim().split(/\r?\n/u).at(-1)?.trim() ?? "";
  const bound =
    /^@([\p{L}\p{N}\p{M}.-]+(?::\d{1,5})?) #(\d{4,8})(?: @([\p{L}\p{N}\p{M}.-]+(?::\d{1,5})?))?$/u.exec(
      last,
    );
  if (!bound) return undefined;
  const top = normalHost(bound[1]!);
  const frame = bound[3] === undefined ? undefined : normalHost(bound[3]);
  if (top === undefined || (bound[3] !== undefined && frame === undefined)) return undefined;
  return frame === undefined
    ? { host: top, code: bound[2]! }
    : { host: frame, code: bound[2]!, embedded: true as const };
}

/**
 * A host as `URL.host` gives it (lowercase, punycode, no default port), without a trailing dot, so
 * a text's binding and a page's host compare as the same name. Undefined when it is no host.
 */
export function normalHost(host: string) {
  // Not `URL.parse`: the phone's Hermes has none.
  let url: URL;
  try {
    url = new URL(`https://${host}`);
  } catch {
    return undefined;
  }
  if (url.hostname === "") return undefined;
  const name = url.hostname.replace(/\.$/u, "");
  return name === "" ? undefined : url.port === "" ? name : `${name}:${url.port}`;
}

/** The registrable site a bound host belongs to, its port dropped. */
export const boundSite = (host: string) => siteOf(host.replace(/:\d+$/u, ""));

/**
 * The code a text the person let the phone read gives the sign-in waiting on the page at `host`
 * (its `URL.host`): the code it binds to that page's site, or, bound to none, its one code
 * (`ambiguous` as `codeInText` marks it). A code bound to another site, or to a frame inside a page
 * (a card's 3-D Secure box), is `elsewhere`.
 */
export function codeForPage(
  text: string,
  host: string,
):
  | { readonly code: string; readonly ambiguous?: true }
  | { readonly refused: "elsewhere" | "none" } {
  const bound = originBoundCode(text);
  if (bound === undefined) return codeInText(text) ?? { refused: "none" };
  const page = normalHost(host);
  return bound.embedded !== true && page !== undefined && boundSite(bound.host) === boundSite(page)
    ? { code: bound.code }
    : { refused: "elsewhere" };
}
