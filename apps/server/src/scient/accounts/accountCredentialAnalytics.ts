/**
 * What `credential.key` and `credential.transfer` report for Accounts: keys handed to a use,
 * refused or replaced while used, and sign-ins sent to other computers. Closed reasons, counts
 * and a site's host only; never a key, a name the person chose, or an address.
 */
import type {
  AccountsError,
  AccountsSnapshot,
  AccountSummary,
  ProfileReceived,
  ProfileSendLog,
  SessionReceiveOutcome,
} from "@t3tools/contracts/scient/accounts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { CredentialAnalytics, type Credential } from "../../telemetry/CredentialAnalytics.ts";

/**
 * The credential analytics the server composed, read once while a long-lived service is built: its
 * own background work runs without them in context. Runs nothing when there are none.
 */
export const capturedCredentialAnalytics = Effect.map(
  Effect.serviceOption(CredentialAnalytics),
  (service) =>
    (
      use: (credentials: CredentialAnalytics["Service"]) => Effect.Effect<void>,
    ): Effect.Effect<void> =>
      Option.isSome(service) ? use(service.value) : Effect.void,
);
export type CapturedCredentialAnalytics = Effect.Success<typeof capturedCredentialAnalytics>;

export type KeyRefusedReason =
  | "denied"
  | "not_found"
  | "invalid_input"
  | "unavailable"
  | "conflict"
  | "unsupported"
  | "service_refused"
  | "other_use";

const ERROR_REASONS: Readonly<Record<AccountsError["reason"], KeyRefusedReason>> = {
  "not-found": "not_found",
  "invalid-input": "invalid_input",
  unavailable: "unavailable",
  conflict: "conflict",
  unsupported: "unsupported",
  denied: "denied",
};

export const keyRefusedReason = (error: Pick<AccountsError, "reason">): KeyRefusedReason =>
  ERROR_REASONS[error.reason];

/**
 * An API key as a credential: dictation when it serves speech only, else `api_key`, with the host
 * of the first site it is bound to. `owner` is a public identity of its use, never the key's name.
 */
export function keyCredential(
  accountId: string,
  summary: Pick<AccountSummary, "details"> | undefined,
  options: { readonly owner?: string | undefined; readonly dictation?: boolean } = {},
): Credential {
  const details = summary?.details.kind === "api-key" ? summary.details : undefined;
  const site = details?.sites[0];
  return {
    kind: options.dictation === true || details?.speechOnly === true ? "dictation" : "api_key",
    id: accountId,
    ...(options.owner === undefined ? {} : { owner: options.owner }),
    ...(site === undefined ? {} : { site }),
  };
}

/** The uses still holding a key: custom models, transcription engines and agents' variables. */
export function keyConsumers(
  snapshot: Pick<AccountsSnapshot, "keyConsumers" | "keyLinks">,
  accountId: string,
): { readonly consumers: number; readonly transcriptionOnly: boolean } {
  const held = (snapshot.keyConsumers ?? []).filter((entry) => entry.accountId === accountId);
  const linked = (snapshot.keyLinks ?? []).filter((link) => link.accountId === accountId).length;
  return {
    consumers: held.length + linked,
    transcriptionOnly:
      linked === 0 && held.length > 0 && held.every((entry) => entry.kind === "transcription"),
  };
}

/** A computer's copies of one profile, as one credential: the sites travel as a count only. */
export const transferCredential = (profileId: string, computer: string): Credential => ({
  kind: "website",
  id: `transfer:${profileId}:${computer}`,
});

/**
 * What another computer newly confirmed applying, from the send log: a whole jar, and the distinct
 * sites of the copies with a revision after `from` up to `to`. Undefined when nothing new.
 */
export function deliveredCopies(
  log: ProfileSendLog,
  from: number,
  to: number,
): { readonly siteCount?: number } | undefined {
  const inRange = (revision: number) => revision > from && revision <= to;
  const sites = new Set(
    log.units.flatMap((unit) => (unit.kind === "copy" && inRange(unit.revision) ? unit.sites : [])),
  );
  if (sites.size > 0) return { siteCount: sites.size };
  return log.jar !== undefined && inRange(log.jar) ? {} : undefined;
}

export type TransferRejectedReason = "denied" | "cap" | "blocked" | "failed" | "unavailable";

/**
 * A receive's outcome as transfer stages: one `applied` with the sites a copy was written for, and
 * one `rejected` per closed reason with its sites. Stale, busy (tried again), kept, same and
 * sign-out units report nothing.
 */
export function receivedStages(
  units: ReadonlyArray<{
    readonly sites: ReadonlyArray<string>;
    readonly outcome: SessionReceiveOutcome;
  }>,
): ReadonlyArray<{
  readonly stage: "applied" | "rejected";
  readonly reason?: TransferRejectedReason;
  readonly siteCount: number;
}> {
  const groups = new Map<"applied" | "blocked" | "failed", Set<string>>();
  for (const unit of units) {
    const group =
      unit.outcome === "copied"
        ? "applied"
        : unit.outcome === "blocked"
          ? "blocked"
          : unit.outcome === "failed" || unit.outcome === "restore-failed"
            ? "failed"
            : undefined;
    if (group === undefined) continue;
    const sites = groups.get(group) ?? new Set<string>();
    for (const site of unit.sites) sites.add(site);
    groups.set(group, sites);
  }
  return [...groups].map(([group, sites]) =>
    group === "applied"
      ? { stage: "applied" as const, siteCount: sites.size }
      : { stage: "rejected" as const, reason: group, siteCount: sites.size },
  );
}

export type TransferEndReason = "withdrawn" | "forgotten" | "expired" | "revoked" | "replaced";

/** A sender's copies in one profile ending: their distinct sites, and the age of its last send. */
export function endedCopies(
  entry: Pick<ProfileReceived, "sentAt" | "units">,
  now: number,
): { readonly siteCount: number; readonly ageMs?: number } | undefined {
  const sites = new Set(
    entry.units.flatMap((unit) =>
      unit.outcome === "copied" || unit.outcome === "same" ? unit.sites : [],
    ),
  );
  if (sites.size === 0) return undefined;
  const sentAt = Date.parse(entry.sentAt);
  return {
    siteCount: sites.size,
    ...(Number.isFinite(sentAt) ? { ageMs: Math.max(0, now - sentAt) } : {}),
  };
}
