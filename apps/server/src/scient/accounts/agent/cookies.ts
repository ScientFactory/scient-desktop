import { typedDigest } from "../AccountsService.ts";
import { type AccountSummary, DEFAULT_BROWSER_PROFILE_ID, SessionCookie } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const AccountCookies = Schema.Array(SessionCookie);

/** Continuity after submitting the saved username and password. Empty jars prove nothing. */
export function pinnedSessionDigest(
  account: AccountSummary,
  cookies: ReadonlyArray<SessionCookie>,
) {
  const { details } = account;
  if (details.kind !== "website" || !details.username) return undefined;
  const jar = cookies.filter((cookie) => !cookie.partitionKey && cookie.value);
  if (!jar.some((cookie) => cookie.httpOnly && cookie.secure)) return undefined;
  return typedDigest(
    JSON.stringify([
      account.accountId,
      details.profileId ?? DEFAULT_BROWSER_PROFILE_ID,
      details.username,
      details.sites,
      details.loginUrl,
      jar
        .map(({ domain, path, name, value }) => JSON.stringify([domain, path, name, value]))
        .sort(),
    ]),
  );
}

/**
 * A Netscape cookie file for curl and Python. The format has no partition, so partitioned
 * cookies are left out rather than widened; host-only cookies say so in the subdomain flag.
 */
export function netscapeCookieJar(cookies: ReadonlyArray<SessionCookie>) {
  const safe = (value: string) => {
    if (/[\r\n\t\0]/.test(value))
      throw new Error("The browser session contains an unsupported cookie.");
    return value;
  };
  return (
    "# Netscape HTTP Cookie File\n" +
    cookies
      .filter((cookie) => !cookie.partitionKey)
      .map((cookie) =>
        [
          `${cookie.httpOnly ? "#HttpOnly_" : ""}${safe(cookie.domain)}`,
          cookie.hostOnly ? "FALSE" : "TRUE",
          safe(cookie.path),
          cookie.secure ? "TRUE" : "FALSE",
          cookie.expires === undefined ? "0" : String(Math.floor(cookie.expires)),
          safe(cookie.name),
          safe(cookie.value),
        ].join("\t"),
      )
      .join("\n") +
    "\n"
  );
}
