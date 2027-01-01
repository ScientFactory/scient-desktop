import { msg, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { AccountsError, type HujiTrialStop } from "@t3tools/contracts/scient/accounts";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { useAtomCommand } from "~/state/use-atom-command";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { toastManager } from "~/components/ui/toast";
import { accountsState } from "./accountsState";
import { type SavedAccount, withSavedAccounts } from "./accountsView";

const isAccountsError = Schema.is(AccountsError);
const NOTHING_SAVED = Atom.make<ReadonlyArray<SavedAccount>>([]);

export function useAccounts(environmentId: EnvironmentId | null) {
  const query = useEnvironmentQuery(
    environmentId === null ? null : accountsState.snapshot({ environmentId, input: {} }),
  );
  const scope = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const permitted = useAtomValue(accountsState.save.permissionAtom(environmentId));
  const saved = useAtomValue(
    environmentId === null ? NOTHING_SAVED : accountsState.savedAccounts(environmentId),
  );
  const data = query.error || !query.data ? null : withSavedAccounts(query.data, saved);
  return {
    ...query,
    data,
    // A refresh after each change keeps the last snapshot; writes stay enabled meanwhile.
    canWrite: scope && permitted && !query.error && query.data != null,
  };
}

export function useAccountCommand<A, E, I>(
  command: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: I }, A, E>,
  environmentId: EnvironmentId,
) {
  const run = useAtomCommand(command, { reportFailure: false, reportDefect: false });
  const m = useMessages();
  return async (
    input: I,
    options?: { quiet?: boolean },
  ): Promise<
    | { ok: true; value: A }
    | {
        ok: false;
        conflict?: boolean;
        unavailable?: boolean;
        resetHujiSetup?: boolean;
        hujiTrialStop?: HujiTrialStop;
        invalidInput?: boolean;
        message?: string;
      }
  > => {
    const result = await run({ environmentId, input });
    if (result._tag === "Success") {
      const value = result.value;
      if (
        !options?.quiet &&
        value &&
        typeof value === "object" &&
        "warnings" in value &&
        Array.isArray(value.warnings)
      ) {
        for (const warning of value.warnings)
          if (typeof warning === "string") toastManager.add({ type: "error", title: warning });
      }
      return { ok: true, value };
    }
    // Account errors are written for the user; anything else stays generic.
    const error = Cause.squash(result.cause);
    if (!options?.quiet)
      toastManager.add({
        type: "error",
        title: isAccountsError(error) ? error.message : m(msg("Account action failed")),
      });
    return {
      ok: false,
      ...(isAccountsError(error) ? { message: error.message } : {}),
      invalidInput: isAccountsError(error) && error.reason === "invalid-input",
      ...(isAccountsError(error) && error.hujiTrialStop
        ? { hujiTrialStop: error.hujiTrialStop }
        : {}),
      resetHujiSetup: isAccountsError(error) && error.resetHujiSetup === true,
      unavailable: isAccountsError(error) && error.reason === "unavailable",
      conflict: isAccountsError(error) && error.reason === "conflict",
    };
  };
}

export function usePasswordStorePermission(environmentId: EnvironmentId) {
  return useAtomValue(accountsState.passwordStore.permissionAtom(environmentId));
}
