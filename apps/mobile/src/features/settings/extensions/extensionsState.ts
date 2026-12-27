import {
  type AtomCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ExtensionsInventory } from "@t3tools/contracts/scient/extensions";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime as runtime } from "../../../connection/runtime";
import { type ChangeLock, readLanded, sendChange } from "./connectorOptions";

type Target = { readonly environmentId: EnvironmentId };

// Never log command failures. A failed request can contain a typed key.
export const quiet = { reportFailure: false, reportDefect: false };

const changes = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
  label: "extensions:changes",
  tag: WS_METHODS.extensionsSubscribeChanges,
});

/** Outlives the pages, so one reopened during a change is locked like the one that sent it. */
export const changeLock = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<ChangeLock>({ sending: false }).pipe(Atom.keepAlive),
);

export const inventory = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "extensions:list",
  tag: WS_METHODS.extensionsList,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
  refreshTrigger: ({ environmentId }: Target) => changes({ environmentId, input: {} }),
  onAnswer: ({ environmentId }, answer, registry) =>
    Effect.sync(() => readLanded(registry, changeLock(environmentId), answer)),
});

export const extensions = {
  update: createEnvironmentRpcCommand(runtime, {
    label: "extensions:update",
    tag: WS_METHODS.extensionsConnectorUpdate,
  }),
  remove: createEnvironmentRpcCommand(runtime, {
    label: "extensions:remove",
    tag: WS_METHODS.extensionsConnectorRemove,
  }),
  undo: createEnvironmentRpcCommand(runtime, {
    label: "extensions:undo",
    tag: WS_METHODS.extensionsConnectorUndo,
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

/**
 * Sends `update`, `remove` or `undo`, each of which answers with the list as it left it. `basis`
 * is the list the change was built from; `undefined` means it was refused and nothing was sent.
 */
export function changeConnectors<W extends Target, E>(
  registry: AtomRegistry.AtomRegistry,
  command: AtomCommand<W, ExtensionsInventory, E>,
  target: W,
  basis: ExtensionsInventory,
) {
  return sendChange(
    registry,
    inventory({ environmentId: target.environmentId, input: {} }),
    changeLock(target.environmentId),
    basis,
    () => runAtomCommand(registry, command, target, quiet),
  );
}
