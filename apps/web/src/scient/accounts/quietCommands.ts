import { type AtomCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { accountsState } from "./accountsState";

/** An accounts command run in the background: its failure comes back to the caller, unlogged. */
export const runQuietly = <I, A, E>(
  registry: AtomRegistry.AtomRegistry,
  command: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: I }, A, E>,
  environmentId: EnvironmentId,
  input: I,
) => runAtomCommand(registry, command, { environmentId, input }, { reportFailure: false });

/** The current Accounts snapshot, read in the background; external identities are left out. */
export const readSnapshotQuietly = (
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
) =>
  runQuietly(registry, accountsState.readSnapshot, environmentId, { omitExternalIdentities: true });
