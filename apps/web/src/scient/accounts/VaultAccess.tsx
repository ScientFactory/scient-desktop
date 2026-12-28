import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AccountStoresStatus } from "@t3tools/contracts/scient/accounts";
import { T } from "gt-react";
import { useState } from "react";
import { accountsState } from "./accountsState";
import { useAccountCommand } from "./useAccounts";

type Vault = AccountStoresStatus["scient"];
type Status = "idle" | "checking" | "open" | "unverified" | NonNullable<Vault["keychainCheck"]>;

export function useVaultCheck(environmentId: EnvironmentId, store: Vault) {
  const read = useAccountCommand(accountsState.readSnapshot, environmentId);
  const [status, setStatus] = useState<Status>("idle");
  const check = async () => {
    setStatus("checking");
    const result = await read({ omitExternalIdentities: true, verifyVault: true });
    const checked = result.ok ? result.value.stores.scient : undefined;
    if (
      !checked?.verified ||
      checked.usesHelper !== store.usesHelper ||
      checked.protection !== store.protection ||
      checked.credentialsHelper !== store.credentialsHelper
    ) {
      setStatus("unverified");
      return;
    }
    setStatus(checked.usesHelper ? (checked.keychainCheck ?? "open") : "open");
  };
  return { status, check, checking: status === "checking" };
}

export function VaultCheckResult({ status }: { status: Status }) {
  if (status === "idle") return null;
  return (
    <p role="status" className="text-sm">
      {status === "verified" ? (
        <T>The vault is open. Keychain allowed a fresh read without prompting.</T>
      ) : status === "interaction" ? (
        <T>The vault is open. Keychain needs approval for a new session.</T>
      ) : status === "missing" ? (
        <T>The vault is open, but its Keychain item is missing.</T>
      ) : status === "denied" || status === "failed" ? (
        <T>The vault is open, but Keychain access could not be verified.</T>
      ) : status === "open" ? (
        <T>Verified access to the open vault.</T>
      ) : status === "checking" ? (
        <T>Checking…</T>
      ) : (
        <T>Couldn’t verify access. Reopen Scient and try again.</T>
      )}
    </p>
  );
}
