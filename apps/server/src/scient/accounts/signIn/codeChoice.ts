import { boundSite, normalHost } from "@t3tools/shared/scientSignInCode";
import type { CodeCandidate } from "./messageCodes.ts";

/** A message or its digits already went into a page: neither is offered again. */
export const usedKeys = (candidate: Pick<CodeCandidate, "key" | "code">) => [
  candidate.key,
  `digits:${candidate.code}`,
];

/** Whether a text binds its code to one of these registrable sites; undefined when it binds none. */
const boundHere = (candidate: CodeCandidate, sites: ReadonlySet<string>) =>
  candidate.bound === undefined ? undefined : sites.has(boundSite(candidate.bound));

/** Bound to the very host of the code's page (`URL.host`), not only to its registrable site. */
const boundToPage = (candidate: CodeCandidate, host: string | undefined) =>
  host !== undefined &&
  candidate.bound !== undefined &&
  normalHost(candidate.bound) === normalHost(host);

/** A code for a frame inside another page (a card's 3-D Secure box): no sign-in asks for one. */
const forSignIn = (candidates: ReadonlyArray<CodeCandidate>) =>
  candidates.filter(({ embedded }) => embedded !== true);

/**
 * Automatic only when certain: the one unused code, sent after the request, no rival on the site,
 * not `ambiguous`, and bound to the code page's host (`@host #code`), or, bound to none, named for
 * the site alone by a sender it accepted, mailed to this login when mail. Another site's text, or
 * mail to another address, is never offered; one bound to a sibling host is offered for a click.
 */
export function chooseCode(
  all: ReadonlyArray<CodeCandidate>,
  context: {
    readonly used: ReadonlySet<string>;
    readonly alone: boolean;
    /** When the submit that asked for the code went; undefined when Scient didn't see one. */
    readonly requestedAt: number | undefined;
    /** Senders whose codes this site accepted. */
    readonly confirmed: ReadonlySet<string>;
    /** The login's registrable sites. */
    readonly sites: ReadonlySet<string>;
    /** The host of the page whose box takes the code; undefined when not yet known. */
    readonly host: string | undefined;
  },
) {
  const candidates = forSignIn(all);
  // Mail to another known address is another login's code, whichever copy of it was read.
  const elsewhere = new Set(
    candidates.filter(({ toAccount }) => toAccount === false).map(({ code }) => code),
  );
  const fresh = candidates.filter(
    (candidate) =>
      boundHere(candidate, context.sites) !== false &&
      !elsewhere.has(candidate.code) &&
      !usedKeys(candidate).some((key) => context.used.has(key)),
  );
  // A code mirrored to Messages and Mail, or sent twice, is still one code.
  const offered = fresh.filter(
    (candidate, index) => fresh.findIndex(({ code }) => code === candidate.code) === index,
  );
  const only = offered.length === 1 ? offered[0] : undefined;
  const { requestedAt } = context;
  const certain = (candidate: CodeCandidate) =>
    requestedAt !== undefined &&
    candidate.at > requestedAt &&
    // Connected sources always require a click, even if Outlook supplied a recipient.
    candidate.sourceId === undefined &&
    candidate.source !== "whatsapp" &&
    // A guess among a message's numbers is the person's to make.
    candidate.ambiguous !== true &&
    (candidate.bound !== undefined
      ? boundToPage(candidate, context.host)
      : // Named only by a sender other services share: the person taps it.
        candidate.named === undefined &&
        context.confirmed.has(candidate.sender) &&
        // A text names no recipient: with no rival sign-in on the site, it is this one's.
        (candidate.source === "messages" || candidate.toAccount === true));
  const automatic =
    only !== undefined &&
    context.alone &&
    fresh.some((candidate) => candidate.code === only.code && certain(candidate))
      ? fresh.find((candidate) => candidate.code === only.code && certain(candidate))
      : undefined;
  return { automatic, offered };
}

/**
 * The codes for this login: those that name its service or are bound to its site, as `chooseCode`
 * picks them; when none does, a single fresh code from anyone is offered for the person's tap,
 * and never typed.
 */
export function chooseCodeFor(
  all: ReadonlyArray<CodeCandidate>,
  context: Parameters<typeof chooseCode>[1],
) {
  const candidates = forSignIn(all);
  const named = candidates.filter(
    (candidate) => candidate.named !== false || boundHere(candidate, context.sites) === true,
  );
  if (named.length) return chooseCode(named, context);
  const { offered } = chooseCode(candidates, context);
  return { automatic: undefined, offered: offered.length === 1 ? offered : [] };
}
