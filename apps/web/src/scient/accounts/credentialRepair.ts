import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import { signInStopped } from "@t3tools/shared/scientAccountSignIn";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";

import type {
  CredentialRepairOutcome,
  CredentialRepairPrompt,
  CredentialRepairSurface,
} from "../analytics/accountBrowserAnalytics";
import type { SignInOpening } from "../extensions/openAuthorizationPage";

/** A sign-in Scient tried or looked at and found not working: the row offers Sign in again. */
const signInBroken = (signIn: AccountSummary["signIn"]) =>
  signIn !== undefined && (signIn.state === "signed-out" || signInStopped(signIn));

/**
 * A website or university sign-in as a repair prompt. `brokenSince` is when the surface showing it
 * learnt it broke; without it, when the row was last seen broken. Undefined for a row that isn't
 * broken (a first sign-in) or isn't a sign-in.
 */
export function accountRepairPrompt(
  account: Pick<AccountSummary, "details" | "signIn"> | undefined,
  surface: CredentialRepairSurface,
  brokenSince?: string,
): CredentialRepairPrompt | undefined {
  const details = account?.details;
  if (details !== undefined && details.kind !== "website") return undefined;
  const broken = signInBroken(account?.signIn);
  if (brokenSince === undefined && !broken) return undefined;
  return {
    surface,
    credentialKind: details && universityDetails(details) ? "university" : "website",
    site: details?.sites[0],
    brokenSince: brokenSince ?? (broken ? account?.signIn?.at : undefined),
  };
}

/** A connector waiting for a sign-in or key, as a repair prompt; undefined while it works. */
export function connectorRepairPrompt(
  connector: Pick<ConnectorSummary, "status" | "source" | "url">,
  surface: CredentialRepairSurface,
): CredentialRepairPrompt | undefined {
  if (connector.status === "connected") return undefined;
  const { source } = connector;
  const owner =
    source.type === "registry" || source.type === "catalog"
      ? source.name
      : source.type === "local"
        ? source.registry?.name
        : undefined;
  return { surface, credentialKind: "connector", credentialOwner: owner, site: connector.url };
}

/** A sign-in that started (its tab or page is open) is `ok`; anything else an `error`. */
export const startedOutcome = (started: boolean): CredentialRepairOutcome =>
  started ? "ok" : "error";

export const openingOutcome = (opening: SignInOpening["outcome"]): CredentialRepairOutcome =>
  opening === "opened" ? "ok" : "error";
