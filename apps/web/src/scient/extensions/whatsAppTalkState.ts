import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppTalkCommand, WhatsAppTalkStatus } from "@t3tools/contracts/scient/whatsapp";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { useContext, useEffect } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";

/**
 * The last complete Talk status each environment answered with. Every command except the
 * ones that list or search something and the verification test answers with the whole status,
 * so the settings page, the sidebar and the send action share one copy.
 */
const whatsAppTalkStatusAtom = Atom.family((environmentId: string) =>
  Atom.make<WhatsAppTalkStatus | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`whatsapp-talk:status:${environmentId}`),
  ),
);

const partialAnswers: ReadonlySet<WhatsAppTalkCommand["action"]> = new Set([
  "groups",
  "test",
  "search",
  "findChats",
  "people",
]);

/**
 * Talk to Scient: inspect, test, enable, share and disable through the server's one method.
 * Kept apart from `whatsAppState` so the link's own commands load without it.
 */
export const whatsAppTalk = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:whatsapp:talk",
  tag: WS_METHODS.whatsappTalk,
  concurrency: {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
      `whatsapp-talk:${environmentId}`,
  },
  onSuccess: ({ environmentId, input }, registry, result) =>
    partialAnswers.has(input.action)
      ? Effect.void
      : Effect.sync(() => registry.set(whatsAppTalkStatusAtom(environmentId), result)),
});

/** The status for a menu built when it opens; null until something has loaded it. */
export const readWhatsAppTalkStatus = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(whatsAppTalk.permissionAtom(environmentId))
    ? appAtomRegistry.get(whatsAppTalkStatusAtom(environmentId))
    : null;

const notPermitted = Atom.make(false).pipe(Atom.withLabel("whatsapp-talk:no-environment"));
const noStatus = Atom.make<WhatsAppTalkStatus | null>(null).pipe(
  Atom.withLabel("whatsapp-talk:no-status"),
);
/** Environments already asked this session; a failed or refused inspect is not retried. */
const inspected = new Set<EnvironmentId>();
/** One inspect per environment at a time, whoever asks. */
const inFlight = new Set<EnvironmentId>();

/**
 * The environment's Talk status, inspected once per session when this connection may use
 * Talk. `refresh` inspects again; a refresh already in flight absorbs the next call.
 */
export function useWhatsAppTalkStatus(environmentId: EnvironmentId | null): {
  readonly talk: WhatsAppTalkStatus | null;
  readonly refresh: () => void;
} {
  const permitted = useAtomValue(
    environmentId ? whatsAppTalk.permissionAtom(environmentId) : notPermitted,
  );
  const talk = useAtomValue(environmentId ? whatsAppTalkStatusAtom(environmentId) : noStatus);
  const registry = useContext(RegistryContext);
  const refresh = () => {
    if (!environmentId || !permitted || inFlight.has(environmentId)) return;
    inFlight.add(environmentId);
    void runAtomCommand(
      registry,
      whatsAppTalk,
      { environmentId, input: { action: "inspect" } },
      { label: whatsAppTalk.label, reportFailure: false, reportDefect: true },
    ).finally(() => inFlight.delete(environmentId));
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the server-owned status once per environment for every reader
  useEffect(() => {
    if (!environmentId || !permitted || inspected.has(environmentId)) return;
    inspected.add(environmentId);
    refresh();
  }, [environmentId, permitted, refresh]);
  return { talk: permitted ? talk : null, refresh };
}
