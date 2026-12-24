import { msg, plural, part, useMessages } from "gt-react";
import type { AccountAccess, AccountSummary, EnvironmentId } from "@t3tools/contracts";
import { toastManager } from "~/components/ui/toast";
import { updateConnector } from "~/scient/extensions/extensionsState";
import { accountsState } from "./accountsState";
import { controllableWays, wayIsOff, type ServiceWay } from "./accountServicesView";
import { useAccountCommand } from "./useAccounts";

const UNDO_NOTICE_MS = 30_000;

/**
 * Agents' use of one account, for every way in at once. Undo puts each way back as it was, and
 * leaves one alone that was changed again since.
 */
export function useAgentsAccess(environmentId: EnvironmentId) {
  const setControls = useAccountCommand(accountsState.setControls, environmentId);
  const setConnector = useAccountCommand(updateConnector, environmentId);
  const readSnapshot = useAccountCommand(accountsState.readSnapshot, environmentId);
  const m = useMessages();
  const report = (failed: number, total: number) => {
    if (failed)
      toastManager.add({
        type: "error",
        title: m(msg`Changed access for ${{ count: total - failed }} of ${{ total }} items`),
      });
  };
  const undo = async (
    changed: ReadonlyArray<Exclude<ServiceWay, { type: "source-control" }>>,
    access: AccountAccess,
  ) => {
    const now = await readSnapshot({});
    const rows = new Map<string, AccountSummary>(
      now.ok ? now.value.accounts.map((row) => [row.accountId, row]) : [],
    );
    const results = await Promise.all(
      changed.flatMap((way) => {
        if (way.type === "connector")
          return [
            setConnector(
              { connectorId: way.connector.connectorId, enabled: way.connector.enabled },
              { quiet: true },
            ),
          ];
        const { accountId, controls } = way.account;
        const row = rows.get(accountId);
        if (row?.controls.access !== access) return [];
        return [
          setControls(
            {
              target: { type: "account", accountId },
              updatedAt: row.updatedAt,
              access: controls.access,
              ...(controls.allowedProjects ? { allowedProjects: controls.allowedProjects } : {}),
            },
            { quiet: true },
          ),
        ];
      }),
    );
    report(results.filter(({ ok }) => !ok).length, results.length);
  };
  return async (ways: ReadonlyArray<ServiceWay>, name: string, on: boolean) => {
    const access = on ? "allowed" : "off";
    const targets = controllableWays(ways).filter((way) => wayIsOff(way) === on);
    const results = await Promise.all(
      targets.map((way) =>
        way.type === "connector"
          ? setConnector({ connectorId: way.connector.connectorId, enabled: on }, { quiet: true })
          : setControls(
              {
                target: { type: "account", accountId: way.account.accountId },
                updatedAt: way.account.updatedAt,
                access,
              },
              { quiet: true },
            ),
      ),
    );
    const changed = targets.filter((_, index) => results[index]?.ok);
    report(targets.length - changed.length, targets.length);
    if (changed.length === 0) return;
    toastManager.add({
      type: "success",
      title: on ? m(msg`Agents can use ${{ name }}`) : m(msg`Agents can't use ${{ name }}`),
      description: m(
        msg`${plural({ count: changed.length }, { one: part`${{ count: changed.length }} way in`, other: part`${{ count: changed.length }} ways in` })}`,
      ),
      timeout: UNDO_NOTICE_MS,
      actionProps: {
        children: m(msg("Undo")),
        onClick: () => void undo(changed, access),
      },
    });
  };
}
