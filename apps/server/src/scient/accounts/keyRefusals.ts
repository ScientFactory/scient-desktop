import type { AccountId, AccountKeyUse } from "@t3tools/contracts/scient/accounts";

/** A use that a provider refused, for one stored version of the key. */
export interface KeyRefusal {
  readonly accountId: AccountId;
  readonly use: AccountKeyUse;
  /** The stored value it was refused for; a new value starts clean. */
  readonly version: string;
  readonly at: string;
  readonly reason?: "invalid" | "permission" | "refused" | undefined;
}

export const sameUse = (left: AccountKeyUse, right: AccountKeyUse) =>
  left.kind === right.kind && left.id === right.id;

/** Read only closed provider codes. Free text and response bodies never enter Accounts. */
export function keyOutcome(response: { status: number; bytes: Uint8Array }) {
  if (response.status >= 200 && response.status < 300) return "ok";
  if (response.status !== 401 && response.status !== 403) return undefined;
  if (response.bytes.length <= 16384) {
    try {
      const body: unknown = JSON.parse(new TextDecoder().decode(response.bytes));
      const error = body && typeof body === "object" && "error" in body ? body.error : undefined;
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code === "invalid_api_key" || code === "api_key_revoked" || code === "api_key_expired")
        return "invalid";
      if (code === "insufficient_scope" || code === "permission_denied") return "permission";
    } catch {
      /* The status still applies. */
    }
  }
  return response.status === 403 ? "permission" : "refused";
}

export type KeyOutcome = NonNullable<ReturnType<typeof keyOutcome>>;

/** A failure belongs to the operation and value that encountered it. */
export function withKeyUse(
  refusals: readonly KeyRefusal[],
  report: Omit<KeyRefusal, "reason"> & { readonly outcome: KeyOutcome },
) {
  const { outcome, ...entry } = report;
  const others = refusals.filter(
    (row) =>
      row.accountId !== entry.accountId ||
      (row.version === entry.version &&
        !sameUse(row.use, entry.use) &&
        !(outcome === "ok" && row.reason === "invalid")),
  );
  // A one-off request reports permission and configuration failures inline. Only a
  // definitive invalid-key response needs a persistent repair for that request.
  const updated =
    outcome === "ok" || (entry.use.kind === "request" && outcome !== "invalid")
      ? others
      : [...others, { ...entry, reason: outcome }];
  const unresolved = updated.filter(
    (row) => row.accountId === entry.accountId && row.use.kind !== "connector",
  );
  const invalid = updated.some(
    (row) => row.accountId === entry.accountId && row.reason === "invalid",
  );
  const reason = invalid
    ? "invalid"
    : unresolved.some((row) => row.reason === "permission")
      ? "permission"
      : unresolved.length
        ? "refused"
        : undefined;
  return {
    refusals: updated,
    reason,
    key: invalid ? "refused" : outcome === "ok" ? "works" : "unchanged",
  } as const;
}
