// oxlint-disable effecttsgo/global-date -- browser cookies use wall time.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as Effect from "effect/Effect";
import type { BrowserContext, Page } from "playwright-core";
import { getDomain } from "tldts";
import { keptCookies } from "../accounts/keepServerSessionCookies.ts";

export interface IsolatedSignIn {
  readonly threadId: ThreadId;
  readonly tabId: string;
  readonly active: () => boolean;
  readonly discard: () => void;
  readonly save: (profileId: string) => Effect.Effect<boolean>;
}

export function signInSite(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    /(?:^|\.)(localhost|local|internal|home|lan)\.?$/i.test(url.hostname)
  )
    return undefined;
  return getDomain(url.hostname, { allowPrivateDomains: true }) ?? undefined;
}

// Sign-in may visit an identity provider. Keep only the requested site's cookies, never
// a second site's identity or the contents of the page. The destination is a new profile.
export async function saveSiteCookies(
  page: Page,
  site: string,
  destination: () => Promise<BrowserContext>,
) {
  if (signInSite(page.url()) !== site) return false;
  const cookies = (await page.context().cookies()).filter((c) => {
    const host = c.domain.replace(/^\./, "");
    return (host === site || host.endsWith("." + site)) && !c.partitionKey;
  });
  if (!cookies.length || signInSite(page.url()) !== site) return false;
  const persistent = keptCookies(cookies, cookies, Date.now() / 1000);
  await (
    await destination()
  ).addCookies([...cookies.filter((c) => c.expires !== -1 || !c.httpOnly), ...persistent]);
  return true;
}
