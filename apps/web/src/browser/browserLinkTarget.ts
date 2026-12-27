import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { BrowserLinkTarget } from "@t3tools/contracts/settings";

import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";
import { readEnvironmentScope } from "~/state/session";
import { isPreviewAvailableFor } from "./previewRuntime";
import { isWebUrl } from "@t3tools/shared/url";

export { isWebUrl };

export interface ResolveLinkTargetInput {
  readonly url: string;
  readonly event: {
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly shiftKey?: boolean | undefined;
    readonly altKey?: boolean | undefined;
    readonly button?: number | undefined;
  };
  readonly preference: BrowserLinkTarget;
  readonly canOpenInApp: boolean;
}

/**
 * Modifiers always escape the in-app browser default for this gesture.
 * In-app routing also requires runtime support, a loadable URL and no sign-in.
 */
export function resolveLinkTarget(input: ResolveLinkTargetInput): BrowserLinkTarget {
  if (
    input.event.metaKey ||
    input.event.ctrlKey ||
    input.event.shiftKey ||
    input.event.altKey ||
    input.event.button === 1
  )
    return "system";
  if (input.preference !== "app") return "system";
  if (!input.canOpenInApp) return "system";
  if (!isWebUrl(input.url)) return "system";
  if (isSignInUrl(input.url)) return "system";
  return "app";
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Sign-in URLs stay in the system browser, where accounts/passkeys and a visible origin already exist.
 * OAuth code/PKCE parameters and loopback /launch or /callback identify provider sign-in flows.
 */
export function isSignInUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const query = parsed.searchParams;
  if (query.has("code_challenge")) return true;
  if (query.has("client_id") && (query.has("response_type") || query.has("redirect_uri"))) {
    return true;
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) return false;
  const path = parsed.pathname.replace(/\/+$/, "");
  if (path === "/launch") return true;
  return (
    path.endsWith("/callback") && query.has("state") && (query.has("code") || query.has("error"))
  );
}

/** Before hydration, the default "system" would ignore a saved "app" link target. */
export async function resolveBrowserLinkTargetPreference(): Promise<BrowserLinkTarget> {
  await ensureClientSettingsHydrated();
  return getClientSettings().browserLinkTarget;
}

export function canOpenLinksInApp(threadRef: ScopedThreadRef | null | undefined): boolean {
  return (
    threadRef != null &&
    readEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope) &&
    isPreviewAvailableFor(threadRef.environmentId)
  );
}
