import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { type ConnectorChoiceView, choiceViewOf, isWithheldIn } from "./ConnectorAccounts.ts";
import {
  type ConnectorRecord,
  type ConnectorStateData,
  makeConnectorStateStore,
} from "./ConnectorStateStore.ts";

/**
 * Availability alone; the grant also requires the connector to be enabled. A project that chose
 * another connection to the same address never gets this one (`view`: stored connectors only).
 */
export const isAvailableIn = (
  record: ConnectorRecord,
  projectId: ProjectId | undefined,
  view: ConnectorChoiceView | undefined,
) =>
  (view === undefined || !isWithheldIn(record, projectId, view)) &&
  (record.availability.type === "all-projects" ||
    (projectId !== undefined && record.availability.projectIds.includes(projectId)));

/** Names nothing: the agent that asked may not learn what the connector is called. */
export const NOT_FOR_THIS_AGENT =
  "This connector is not available to this agent. The person can choose this agent on its page in Settings → Extensions.";

/** Whether the agent is one the person chose; every agent when none were chosen or it is unknown. */
export const isForAgent = (
  record: ConnectorRecord,
  providerInstanceId: ProviderInstanceId | undefined,
) =>
  record.agents === undefined ||
  providerInstanceId === undefined ||
  record.agents.includes(providerInstanceId);

/** Whether it may be used at all: the person has it on, and its plugin (if any) can use it. */
export const isOn = (record: Pick<ConnectorRecord, "enabled" | "suspended">) =>
  record.enabled && record.suspended !== true;

/** Recheck running exchanges against the very state that was committed, before notifying clients. */
export const makeWatchedConnectorStore = Effect.fn("ConnectorAccess.makeWatchedConnectorStore")(
  function* (stateDir: string) {
    // Only stored hosted exchanges depend on these grants. A project can choose a different
    // connection at the same address, so a change to another record can matter too.
    const activeGrants = new Set<(state: ConnectorStateData, view: ConnectorChoiceView) => void>();
    const savedStore = yield* makeConnectorStateStore(stateDir, (state) => {
      if (activeGrants.size === 0) return;
      const view = choiceViewOf(state);
      for (const check of activeGrants) check(state, view);
    });
    const watchGrant = (
      record: ConnectorRecord,
      projectId: ProjectId | undefined,
      agent: ProviderInstanceId | undefined,
    ) =>
      Effect.acquireRelease(
        Effect.suspend(() => {
          const access = new AbortController();
          const check = (next: ConnectorStateData, view: ConnectorChoiceView) => {
            const current = next.connectors.find(
              (entry) => entry.connectorId === record.connectorId,
            );
            if (
              current === undefined ||
              !isOn(current) ||
              !isAvailableIn(current, projectId, view) ||
              !isForAgent(current, agent) ||
              // A sign-in or key swap replaces the auth record and advances its revision.
              // Rediscovery alone bumps the revision but keeps the same auth object.
              (current.status === "connected" &&
                current.auth !== record.auth &&
                current.authRevision !== record.authRevision) ||
              // Other headers can name another tenant.
              current.headers?.ref !== record.headers?.ref ||
              // What it answered belongs to its old address.
              current.url !== record.url
            )
              access.abort();
          };
          // Watch first, then read: a save landing in between is seen by one or the other. The route
          // checked the grant earlier, and admission may have yielded since.
          activeGrants.add(check);
          return Effect.map(savedStore.read, (state) => {
            check(state, choiceViewOf(state));
            return { signal: access.signal, check };
          });
        }),
        ({ check }) =>
          Effect.sync(() => {
            activeGrants.delete(check);
          }),
      ).pipe(Effect.map(({ signal }) => signal));
    return { savedStore, watchGrant };
  },
);
