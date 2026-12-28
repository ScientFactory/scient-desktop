/**
 * Source Control sign-ins as credentials: one per forge and host, named by the forge's public
 * kind and the host only, never the account.
 *
 * @module SourceControlCredentials
 */
import type { SourceControlProviderDiscoveryItem } from "@t3tools/contracts/sourceControl";
import * as Option from "effect/Option";

import type { Credential, CredentialState } from "./CredentialAnalytics.ts";

/** A forge sign-in on one host: the forge's kind is public, the host is its site. */
export const sourceControlCredential = (kind: string, host: string): Credential => ({
  kind: "source_control",
  id: `${kind}:${host}`,
  owner: kind,
  site: host,
});

/**
 * One credential per host a forge's discovery found a sign-in for, working when any account there
 * is signed in. A forge with no account found holds no credential.
 */
function sourceControlStates(
  item: Pick<SourceControlProviderDiscoveryItem, "kind" | "auth">,
): ReadonlyArray<CredentialState> {
  const { auth } = item;
  const hosts = new Map<string, boolean>();
  for (const account of auth.accounts ?? [])
    hosts.set(account.host, (hosts.get(account.host) ?? false) || account.authenticated);
  if (
    hosts.size === 0 &&
    Option.isSome(auth.host) &&
    (auth.status === "authenticated" || Option.isSome(auth.account))
  )
    hosts.set(auth.host.value, auth.status === "authenticated");
  return [...hosts].map(([host, working]) => ({
    credential: sourceControlCredential(item.kind, host),
    working,
  }));
}

// Each forge's latest discovery in this run; discovery runs when a client asks, never at start.
const discovered = new Map<string, ReadonlyArray<CredentialState>>();

/** Keeps a forge's discovered sign-ins for the inventory. */
export function observeSourceControlAuth(
  item: Pick<SourceControlProviderDiscoveryItem, "kind" | "auth">,
): void {
  discovered.set(item.kind, sourceControlStates(item));
}

/** Every forge's sign-ins as last discovered; undefined before any discovery this run. */
export const discoveredSourceControl = (): ReadonlyArray<CredentialState> | undefined =>
  discovered.size === 0 ? undefined : [...discovered.values()].flat();
