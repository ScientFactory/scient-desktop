import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, plural, part, useMessages } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import { updateConnector } from "~/scient/extensions/extensionsState";
import { accountsState } from "./accountsState";
import { controllableWays, wayIsOff, type ServiceWay } from "./accountServicesView";
import { useAccountCommand } from "./useAccounts";

const UNDO_NOTICE_MS = 30_000;

/** Puts one way back as it was; false when it changed since, and is left as it is. */
type PutBack = () => Promise<boolean>;

/** Agents' use of one account, for every way in at once, with one Undo. */
export function useAgentsAccess(environmentId: EnvironmentId) {
  const setControls = useAccountCommand(accountsState.setControls, environmentId);
  const setConnector = useAccountCommand(updateConnector, environmentId);
  const m = useMessages();
  const partly = (done: number, total: number) =>
    m(msg`Changed access for ${{ count: done }} of ${{ total }} items`);
  /** Undefined when the change didn't take. */
  const change = async (
    way: ReturnType<typeof controllableWays>[number],
    on: boolean,
  ): Promise<PutBack | undefined> => {
    if (way.type === "connector") {
      const { connectorId, enabled, updatedAt: seen } = way.connector;
      const done = await setConnector(
        { connectorId, enabled: on, ifUpdatedAt: seen },
        { quiet: true },
      );
      if (!done.ok) return undefined;
      const ifUpdatedAt = done.value.updatedAt;
      return async () =>
        ifUpdatedAt !== undefined &&
        (await setConnector({ connectorId, enabled, ifUpdatedAt }, { quiet: true })).ok;
    }
    const { accountId, updatedAt, controls } = way.account;
    const target = { type: "account" as const, accountId };
    const access = on ? "allowed" : "off";
    const done = await setControls({ target, updatedAt, access }, { quiet: true });
    if (!done.ok) return undefined;
    const now = done.value.updatedAt;
    return async () =>
      now !== undefined &&
      (
        await setControls(
          {
            target,
            updatedAt: now,
            access: controls.access,
            ...(controls.allowedProjects ? { allowedProjects: controls.allowedProjects } : {}),
          },
          { quiet: true },
        )
      ).ok;
  };
  const undo = async (changed: ReadonlyArray<PutBack>) => {
    const back = (await Promise.all(changed.map((putBack) => putBack()))).filter(Boolean).length;
    if (back < changed.length)
      toastManager.add({ type: "error", title: partly(back, changed.length) });
  };
  return async (ways: ReadonlyArray<ServiceWay>, name: string, on: boolean) => {
    const targets = controllableWays(ways).filter((way) => wayIsOff(way) === on);
    const changed = (await Promise.all(targets.map((way) => change(way, on)))).filter(
      (putBack) => putBack !== undefined,
    );
    const all = changed.length === targets.length;
    // Source Control's login is listed here and managed there, so it keeps its own access.
    const apart = ways.filter(({ type }) => type === "source-control").length;
    toastManager.add({
      type: all ? "success" : "error",
      title:
        !all || apart
          ? partly(changed.length, targets.length + apart)
          : on
            ? m(msg`Agents can use ${{ name }}`)
            : m(msg`Agents can't use ${{ name }}`),
      ...(all && !apart
        ? {
            description: m(
              msg`${plural({ count: changed.length }, { one: part`${{ count: changed.length }} way in`, other: part`${{ count: changed.length }} ways in` })}`,
            ),
          }
        : {}),
      ...(changed.length
        ? {
            timeout: UNDO_NOTICE_MS,
            actionProps: { children: m(msg("Undo")), onClick: () => void undo(changed) },
          }
        : {}),
    });
  };
}
