import { GOOGLE_SITE } from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HujiClosedAt } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { accountSite } from "@t3tools/shared/scientBrowserSite";

import { recordScientAnalyticsInContext, scientAnalyticsProductContext } from "./client";

/**
 * The computer Scient's browser runs on: the desktop app's own platform, never that of a server
 * it is connected to.
 */
export type BrowserPlatform = "windows" | "macos" | "linux" | "unknown";

const desktopPlatform = () => {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  // Bridges stubbed in tests may leave it out.
  return typeof bridge?.getClientPlatform === "function" ? bridge.getClientPlatform() : undefined;
};

export function browserPlatform(platform = desktopPlatform()): BrowserPlatform {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  return "unknown";
}

export type ChromiumBrowserName = "chrome" | "edge" | "brave" | "chromium" | "other";

export const chromiumBrowserName = (name: string | undefined): ChromiumBrowserName => {
  const lower = name?.toLowerCase() ?? "";
  if (lower.includes("edge")) return "edge";
  if (lower.includes("brave")) return "brave";
  if (lower.includes("chromium")) return "chromium";
  return lower.includes("chrome") ? "chrome" : "other";
};

export type GoogleCopySource = "browser_window" | "browser_import" | "main_copy";

/** The site Google's own sign-ins are reported under. */
export const GOOGLE_ACCOUNT_SITE = accountSite(GOOGLE_SITE);

/** Where a person was asked to repair a sign-in. */
export type CredentialRepairSurface =
  | "composer"
  | "accounts"
  | "needs_you"
  | "notification"
  | "connector_card"
  | "provider_settings"
  | "browser";

/**
 * What the person did with the prompt: `opened` only took them where the repair happens, which
 * records its own answer.
 */
export type CredentialRepairAction = "reconnect" | "opened" | "dismissed";

export type CredentialRepairOutcome = "ok" | "error" | "cancelled";

/** A prompt to repair a sign-in, as the surface showing it knows it. */
export interface CredentialRepairPrompt {
  readonly surface: CredentialRepairSurface;
  readonly credentialKind: "website" | "university" | "connector" | "provider";
  /** A connector's registry or catalog name, or a provider's driver kind: never a chosen name. */
  readonly credentialOwner?: string | undefined;
  /** The site it signs in to, as an address or a host; only the host is sent. */
  readonly site?: string | undefined;
  /** When it was seen broken (ISO time), if the surface knows. */
  readonly brokenSince?: string | undefined;
}

/**
 * Each event's fields: fixed codes, coarse buckets and a site's host (`accountSite`), never names,
 * addresses or paths. `credential.*` events are sent under their own name, the rest as
 * `feature.used`.
 */
export type AccountBrowserEvents = {
  "accounts.autofill": {
    stage:
      | "detected"
      | "offered"
      | "no_match"
      | "dismissed"
      | "selected"
      | "confirmed"
      | "cancelled"
      | "filled"
      | "failed"
      | "edited"
      | "remembered";
    kind: string;
    basis?: string;
    chosenBasis?: string;
    choices?: string;
    position?: string;
    required?: boolean;
    outcome?: string;
    speed?: string;
  };
  readonly "accounts.huji_setup": {
    readonly variant: "guided" | "import";
    readonly stage:
      | "started"
      | "opening"
      | "unavailable"
      | "no_result"
      | "closed"
      | "captured"
      | "manual_pin"
      | "sample_required"
      | "invalid_image"
      | "multiple_entries"
      | "ready";
    readonly closedAt?: HujiClosedAt;
    readonly reveal?: "requested" | "prompted" | "visible";
  };
  /**
   * Scient's browser stopped a Google sign-in page before it ran. `site`: the tab's page, so
   * Google's own for a tab, the site offering Google sign-in for a popup or frame.
   */
  readonly "accounts.google_signin.blocked": {
    readonly variant: "credentials" | "transit" | "rejected";
    readonly context: "tab" | "popup" | "frame";
    readonly site?: string;
  };
  /** One run of the sign-in window in the person's own browser, for the site it opened. */
  readonly "accounts.browser_window": {
    readonly variant:
      | "copied"
      | "partial"
      | "nothing"
      | "cancelled"
      | "busy"
      | "no_browser"
      | "failed";
    readonly browser: ChromiumBrowserName;
    readonly purpose: "google" | "site";
    readonly google: "accepted" | "rejected" | "unknown" | "none";
    readonly site?: string;
  };
  /** One import or refresh of sign-ins from a browser on this computer. */
  readonly "accounts.browser_import": {
    readonly variant: "complete" | "partial" | "blocked" | "failed";
    readonly sourceBrowser: string;
    /** What `importedBucket` counts: an import into Main copies sign-ins. */
    readonly importedUnit: "cookies" | "sign_ins";
    readonly importedBucket: string;
    readonly protectedSkipped: string;
  };
  /** Google's first answer about a copied Google sign-in. */
  readonly "accounts.google_copy.checked": {
    readonly variant: GoogleCopySource;
    readonly outcome: "valid" | "invalid";
    readonly site?: string;
  };
  /** Google stopped accepting a copied sign-in it had been sent. */
  readonly "accounts.google_copy.ended": {
    readonly variant: GoogleCopySource;
    readonly ageBucket: string;
    readonly lastValidBucket: string;
    readonly site?: string;
  };
  /** A person answered a prompt to repair a sign-in. */
  readonly "credential.repair": {
    readonly surface: CredentialRepairSurface;
    readonly action: CredentialRepairAction;
    readonly credentialKind: CredentialRepairPrompt["credentialKind"];
    readonly credentialOwner?: string;
    readonly site?: string;
    readonly outcome?: CredentialRepairOutcome;
    readonly sinceBrokeMs?: number;
  };
};

export type AccountBrowserEventName = keyof AccountBrowserEvents;

/** Records one of these events. Analytics never affects the action it observes. */
export type RecordAccountBrowserEvent = <F extends AccountBrowserEventName>(
  name: F,
  fields: AccountBrowserEvents[F],
) => void;

/**
 * Work whose outcome arrives later, observed under the consent in force when it began: the event
 * carries that consent's context, and the server drops it when consent changed or the server
 * restarted in between.
 */
export interface AccountBrowserObservation {
  /** Undefined when nothing may be collected; then `record` does nothing. */
  readonly context: string | undefined;
  readonly record: RecordAccountBrowserEvent;
}

/** The event as sent: absent fields left out. */
function accountBrowserUiEvent<F extends AccountBrowserEventName>(
  name: F,
  fields: AccountBrowserEvents[F],
  platform: BrowserPlatform,
): { readonly name: string; readonly properties: Record<string, string | number | boolean> } {
  const properties: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(fields))
    if (value !== undefined) properties[key] = value as string | number | boolean;
  return name.startsWith("credential.")
    ? { name, properties }
    : {
        name: "feature.used",
        properties: { ...properties, feature: name, browserPlatform: platform },
      };
}

export function recordInAccountBrowserContext<F extends AccountBrowserEventName>(
  environmentId: EnvironmentId,
  context: string,
  name: F,
  fields: AccountBrowserEvents[F],
): void {
  try {
    recordScientAnalyticsInContext(
      environmentId,
      context,
      accountBrowserUiEvent(name, fields, browserPlatform()),
    );
  } catch {
    // Nothing to do: the observation is lost, the action is not.
  }
}

export function beginAccountBrowserObservation(
  environmentId: EnvironmentId,
): AccountBrowserObservation {
  const context = scientAnalyticsProductContext(environmentId);
  return {
    context,
    record: (name, fields) => {
      if (context !== undefined)
        recordInAccountBrowserContext(environmentId, context, name, fields);
    },
  };
}

/** Records something that just happened. */
export function recordAccountBrowserEvent<F extends AccountBrowserEventName>(
  environmentId: EnvironmentId,
  name: F,
  fields: AccountBrowserEvents[F],
): void {
  beginAccountBrowserObservation(environmentId).record(name, fields);
}

/** One answer to a repair prompt; the time since it broke is measured when the action began. */
export function credentialRepairEvent(
  prompt: CredentialRepairPrompt,
  action: CredentialRepairAction,
  outcome: CredentialRepairOutcome | undefined,
  now: number,
): AccountBrowserEvents["credential.repair"] {
  const brokenAt = prompt.brokenSince === undefined ? Number.NaN : Date.parse(prompt.brokenSince);
  const site = accountSite(prompt.site);
  return {
    surface: prompt.surface,
    action,
    credentialKind: prompt.credentialKind,
    ...(prompt.credentialOwner === undefined ? {} : { credentialOwner: prompt.credentialOwner }),
    ...(site === undefined ? {} : { site }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(Number.isFinite(brokenAt) ? { sinceBrokeMs: Math.max(0, now - brokenAt) } : {}),
  };
}

/** An answer that is complete as it happens: a dismissal, or a press that only opens a place. */
export function recordCredentialRepair(
  environmentId: EnvironmentId,
  prompt: CredentialRepairPrompt,
  action: CredentialRepairAction,
  outcome?: CredentialRepairOutcome,
): void {
  try {
    recordAccountBrowserEvent(
      environmentId,
      "credential.repair",
      credentialRepairEvent(prompt, action, outcome, Date.now()),
    );
  } catch {
    // The observation is lost; the action is not.
  }
}

/**
 * Runs the person's answer to a repair prompt and records it exactly once, when it settles, under
 * the consent in force when it began. A rejection is recorded as `error` and passed on unchanged.
 */
export async function observeCredentialRepair<A>(
  environmentId: EnvironmentId,
  prompt: CredentialRepairPrompt,
  action: CredentialRepairAction,
  run: () => Promise<A>,
  outcomeOf: (result: A) => CredentialRepairOutcome | undefined,
): Promise<A> {
  const observation = beginAccountBrowserObservation(environmentId);
  const startedAt = Date.now();
  const record = (outcome: () => CredentialRepairOutcome | undefined) => {
    try {
      observation.record(
        "credential.repair",
        credentialRepairEvent(prompt, action, outcome(), startedAt),
      );
    } catch {
      // The observation is lost; the action is not.
    }
  };
  let result: A;
  try {
    result = await run();
  } catch (error) {
    record(() => "error");
    throw error;
  }
  record(() => outcomeOf(result));
  return result;
}

const AGE_BUCKETS: ReadonlyArray<readonly [number, string]> = [
  [5 * 60_000, "lt_5m"],
  [30 * 60_000, "5m_30m"],
  [2 * 3_600_000, "30m_2h"],
  [24 * 3_600_000, "2h_24h"],
  [7 * 86_400_000, "1d_7d"],
  [30 * 86_400_000, "7d_30d"],
];

/** A duration as a coarse bucket, so no exact time is sent. */
export function ageBucket(milliseconds: number): string {
  for (const [limit, bucket] of AGE_BUCKETS) if (milliseconds < limit) return bucket;
  return "gt_30d";
}

/** A count as a coarse bucket. */
export function countBucket(count: number): string {
  if (count <= 0) return "0";
  if (count <= 10) return "1_10";
  if (count <= 100) return "11_100";
  return "gt_100";
}
