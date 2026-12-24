import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime as runtime } from "../../../connection/runtime";

type Target = { readonly environmentId: EnvironmentId };

const changes = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
  label: "extensions:changes",
  tag: WS_METHODS.extensionsSubscribeChanges,
});

export const inventory = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "extensions:list",
  tag: WS_METHODS.extensionsList,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
  refreshTrigger: ({ environmentId }: Target) => changes({ environmentId, input: {} }),
});

const writes = {
  scheduler: createAtomCommandScheduler(),
  concurrency: { mode: "serial", key: ({ environmentId }: Target) => environmentId },
  onSuccess: ({ environmentId }: Target, registry: AtomRegistry.AtomRegistry) =>
    Effect.sync(() => registry.refresh(inventory({ environmentId, input: {} }))),
} as const;

export const extensions = {
  update: createEnvironmentRpcCommand(runtime, {
    label: "extensions:update",
    tag: WS_METHODS.extensionsConnectorUpdate,
    ...writes,
  }),
  remove: createEnvironmentRpcCommand(runtime, {
    label: "extensions:remove",
    tag: WS_METHODS.extensionsConnectorRemove,
    ...writes,
  }),
  undo: createEnvironmentRpcCommand(runtime, {
    label: "extensions:undo",
    tag: WS_METHODS.extensionsConnectorUndo,
    ...writes,
  }),
  test: createEnvironmentRpcCommand(runtime, {
    label: "extensions:test",
    tag: WS_METHODS.extensionsConnectorTest,
  }),
  signIn: createEnvironmentRpcCommand(runtime, {
    label: "extensions:sign-in",
    tag: WS_METHODS.extensionsConnectorStartSignIn,
  }),
};
