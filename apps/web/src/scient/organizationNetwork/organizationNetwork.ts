/**
 * The organization network listener of an environment, as its server reports it.
 */
import { useAtomValue } from "@effect/atom-react";
import { subscribe } from "@t3tools/client-runtime/rpc";
import { createEnvironmentSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrganizationNetworkStatus } from "@t3tools/contracts/scient/organizationNetwork";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "~/connection/runtime";

const organizationNetworkStatus = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:organization-network:status",
  subscribe: (_input: null) =>
    subscribe(WS_METHODS.organizationNetworkStatus, {}, { resubscribeOnCompleteAfter: "1 second" }),
});

const NO_STATUS = Atom.make(AsyncResult.initial<OrganizationNetworkStatus, never>());

/** The listener's status once the server has answered, otherwise null. Pass null to skip asking. */
export function useOrganizationNetworkStatus(
  environmentId: EnvironmentId | null,
): OrganizationNetworkStatus | null {
  const result = useAtomValue(
    environmentId === null ? NO_STATUS : organizationNetworkStatus({ environmentId, input: null }),
  );
  return Option.getOrNull(AsyncResult.value(result));
}
