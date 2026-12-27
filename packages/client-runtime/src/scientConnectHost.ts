/**
 * Scient Connect on a computer whose server turns it on and off itself (the desktop app's own).
 * Clients show the choice that server keeps and change it there: an ordinary unlink would only make
 * the computer link again. Other computers and older servers keep T3's client-side linking.
 */
import { AuthRelayReadScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientConnectHostAuthorizeInput,
  ScientConnectHostStatus,
  ScientConnectHostTurnOffInput,
} from "@t3tools/contracts/scient/connectHost";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, msg, type Msg } from "gt-i18n";

import { type CloudLinkChange, reconcileCloudLink } from "./cloudLink.ts";
import type * as EnvironmentRegistry from "./connection/registry.ts";
import { managedRelaySessionAtom } from "./relay/managedRelayState.ts";
import { ManagedRelayClient } from "./relay/managedRelay.ts";
import type { ConnectBinding, ConnectOutcome } from "@t3tools/contracts/relay";
import { trackShutdown, sameBinding } from "./connectShutdown.ts";
export { shutdownNotices, describeShutdown } from "./connectShutdown.ts";
import { subscribe } from "./rpc/client.ts";
import {
  type AtomCommand,
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  createRuntimeCommand,
  createEnvironmentSubscriptionAtomFamily,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  settlePromise,
  squashAtomCommandFailure,
} from "./state/runtime.ts";

/** The person's choice, On while it still connects. */
const isScientConnectHostOn = (status: ScientConnectHostStatus): boolean =>
  !status.off && status.block?.reason !== "revoked";

/** What every client reads from a computer, and the change every client may ask it for. */
export function createScientConnectHost<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  const subscriptionAtom = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:scient-connect:status",
    subscribe: (_input: null) =>
      subscribe(WS_METHODS.scientConnectStatus, {}, { resubscribeOnCompleteAfter: "1 second" }),
  });
  const statusAtom = (environmentId: EnvironmentId) =>
    subscriptionAtom({ environmentId, input: null });
  return {
    statusAtom,
    admissionAtom: Atom.family((id: EnvironmentId) =>
      Atom.make((get) => {
        const status = Option.getOrUndefined(AsyncResult.value(get(statusAtom(id))));
        return status?.managed ? status.admission : undefined;
      }),
    ),
    outcome: createRuntimeCommand(runtime, {
      label: "scient-connect:check-shutdown",
      execute: Effect.fn("ScientConnectHost.outcome")(function* (input: Observation) {
        const service = yield* Effect.serviceOption(ManagedRelayClient);
        if (
          Option.isNone(service) ||
          !service.value.connectOutcome ||
          service.value.relayUrl !== input.relayUrl
        )
          return undefined;
        return yield* service.value.connectOutcome(input).pipe(Effect.timeout("3 seconds"));
      }),
    }),
    /** The choice this server keeps, or undefined where it leaves linking to clients. */
    switchedOnAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => {
        const result = get(statusAtom(environmentId));
        if (AsyncResult.isInitial(result)) return "pending" as const;
        const status = Option.getOrNull(AsyncResult.value(result));
        return status?.managed === true ? isScientConnectHostOn(status) : undefined;
      }),
    ),
    turnOff: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:scient-connect:turn-off",
      tag: WS_METHODS.scientConnectTurnOff,
    }),
  };
}

/** A server older than this status refuses the request by name. */
const lacksHostStatus = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some(
    (reason) => reason._tag === "Die" && String(reason.defect).includes("Unknown request tag"),
  );

/**
 * The status for a change made outside a component, null when the server does not manage it, or
 * undefined when it could not be read.
 */
async function readScientConnectHost<E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<ScientConnectHostStatus, E>>,
): Promise<ScientConnectHostStatus | null | undefined> {
  // A failed subscription stays failed until it is asked again.
  if (AsyncResult.isFailure(registry.get(atom))) registry.refresh(atom);
  const status = await Effect.runPromise(
    AtomRegistry.toStream(registry, atom).pipe(
      // An open subscription is always "waiting", so only a failure's flag means it is being retried.
      Stream.filter((read) =>
        AsyncResult.isFailure(read) ? !read.waiting : !AsyncResult.isInitial(read),
      ),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
      Effect.flatMap(AsyncResult.toExit),
      Effect.map((read) => (read.managed ? read : null)),
      Effect.catchCause((cause) => Effect.succeed(lacksHostStatus(cause) ? null : undefined)),
      Effect.timeoutOption("3 seconds"),
    ),
  );
  return Option.getOrUndefined(status);
}

type Observation = {
  readonly relayUrl: string;
  readonly clerkToken: string;
  readonly observed: ConnectBinding & { readonly environmentId: EnvironmentId };
};
type HostCommand<Input> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: Input },
  ScientConnectHostStatus,
  unknown
>;

export interface ScientConnectHostClient<E> {
  readonly statusAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<ScientConnectHostStatus, E>>;
  readonly outcome?: AtomCommand<Observation, ConnectOutcome | undefined, unknown>;
  readonly turnOff: HostCommand<ScientConnectHostTurnOffInput>;
  /**
   * Lends this client's sign-in to turn Scient Connect on. The computer accepts one only from its
   * own desktop app, so phones have none.
   */
  readonly turnOn?: {
    readonly authorize: HostCommand<ScientConnectHostAuthorizeInput>;
    /** Why it is not connected yet, or null. */
    readonly describe: (status: ScientConnectHostStatus, resolve: M) => string | null;
  };
}

const quiet = { reportFailure: false } as const;

/**
 * T3's link change, except on a computer that manages itself: its server turns Scient Connect on
 * and off, so Off holds and no client links around it. Preferences are saved as T3 saves them.
 */
export const createScientConnectReconcile =
  <E>(
    registry: AtomRegistry.AtomRegistry,
    host: ScientConnectHostClient<E>,
  ): typeof reconcileCloudLink =>
  async (input, client) => {
    const { environmentId, desired } = input;
    const failure = (result: AtomCommandResult<unknown, unknown>): CloudLinkChange =>
      result._tag === "Success" || isAtomCommandInterrupted(result)
        ? { kind: "interrupted" }
        : { kind: "failed", cause: squashAtomCommandFailure(result) };
    const refused = (message: string | Msg): CloudLinkChange => ({
      kind: "failed",
      cause: new Error(client.resolve(message)),
    });

    if (!client.hasScope(AuthRelayReadScope) || !client.hasScope(AuthRelayWriteScope)) {
      return refused(
        msg("This connection needs permission to view and manage Scient Connect settings."),
      );
    }
    const original = client.readState()?.connect;
    const status = await readScientConnectHost(registry, host.statusAtom(environmentId));
    if (status === undefined) {
      // Unlinking a computer that sets itself up would only make it link again.
      return refused(msg("Wait until the current Scient Connect settings can be read."));
    }
    if (desired.observedAdmission && desired.observedAdmission !== status?.admission)
      return refused(msg("Connect to the computer again and check its current settings."));
    if (status === null) return reconcileCloudLink(input, client);
    if (original && !sameBinding(original, status.connect))
      return refused(msg("Settings changed on the computer."));

    const operation =
      desired.operation ??
      (desired.holdWebhooksWhileOffline !== undefined
        ? "webhooks"
        : desired.managedTunnel
          ? "on"
          : "off");
    const link = client.readState();
    const accountId =
      client.accountSwitch?.accountId ?? registry.get(managedRelaySessionAtom)?.accountId;
    const computer = desired.computer ?? environmentId;
    if (operation === "off") {
      if (desired.publish) return refused(msg("Turn off Agent activity first"));
      if ((!host.turnOn || status.mayTurnOn !== true) && (!status.connect || !status.admission)) {
        return refused(msg("Update Scient or turn off Scient Connect on the computer."));
      }
      if (status.connect && !sameBinding(status.connect, link?.connect) && !status.off)
        return refused(msg`Settings changed on ${{ computer }}.`);
      const expected = status.connect;
      const session = registry.get(managedRelaySessionAtom);
      const atom = host.statusAtom(environmentId);
      const live = () => Option.getOrUndefined(AsyncResult.value(registry.get(atom)));
      const tracking = trackShutdown(
        registry,
        environmentId,
        computer,
        async () => {
          if (
            !host.outcome ||
            !session ||
            !expected ||
            !link?.relayUrl ||
            link.cloudUserId !== session.accountId ||
            session !== registry.get(managedRelaySessionAtom)
          )
            return;
          const token = await Effect.runPromise(
            session.readClerkToken().pipe(
              Effect.timeout("3 seconds"),
              Effect.orElseSucceed(() => null),
            ),
          );
          if (!token || session !== registry.get(managedRelaySessionAtom)) return;
          const result = await runAtomCommand(
            registry,
            host.outcome,
            {
              clerkToken: token,
              relayUrl: link.relayUrl,
              observed: { ...expected, environmentId },
            },
            quiet,
          );
          return result._tag === "Success" ? result.value : undefined;
        },
        live,
        status,
        !!input.throughTunnel,
        (notify) => registry.subscribe(atom, notify),
      );

      const answer = await Effect.runPromise(
        Effect.promise((signal) =>
          runAtomCommand(
            registry,
            host.turnOff,
            {
              environmentId,
              input: {
                ...(expected ? { expected } : {}),
                ...(status.admission ? { admission: status.admission } : {}),
              },
            },
            { ...quiet, signal },
          ),
        ).pipe(Effect.timeoutOption("5 seconds")),
      );
      if (Option.isSome(answer)) {
        const result = answer.value;
        if (result._tag === "Success") tracking.observe(result.value);
        else if (!isAtomCommandOutcomeUnknown(result) && !isAtomCommandInterrupted(result)) {
          tracking.discard();
          return failure(result);
        }
      }
      client.onTunnelsChanged();
      client.refreshState();
      void client.refreshRelayEnvironments();
      const progress = await tracking.watch();
      if (progress === "stopped" || progress === "local") return { kind: "saved" };
      return { kind: "tracking" };
    }

    // A managed host cannot publish activity alone. The connection may have changed
    // while onboarding was open, so never silently leave it on or authorize it here.
    if (operation === "onboard" && !desired.managedTunnel)
      return refused(
        status.phase === "connected"
          ? msg("Settings changed on the computer.")
          : msg("Scient Connect is not on yet."),
      );
    if (operation === "on" || operation === "onboard") {
      if (!host.turnOn || status.mayTurnOn === false)
        return refused(msg("Turn it on at the computer"));
      const token = await settlePromise(client.readClerkToken);
      if (token._tag === "Failure") return failure(token);
      if (!token.value || !accountId)
        return refused(msg("Sign in to Scient Connect before enabling this."));
      const result = await runAtomCommand(
        registry,
        host.turnOn.authorize,
        { environmentId, input: { accountId, token: token.value, turnOn: true } },
        quiet,
      );
      client.onTunnelsChanged();
      client.refreshState();
      if (result._tag === "Failure") return failure(result);
      const { phase, block } = result.value;
      if (phase === "blocked" && block?.reason === "limit")
        return { kind: "tunnel-limit", maxTunnels: block.maxTunnels };
      if (phase === "waiting-to-retry") return { kind: "interrupted" };
      if (phase !== "connected")
        return refused(
          host.turnOn.describe(result.value, client.resolve) ??
            msg("Scient Connect is not on yet."),
        );
      if (operation === "onboard") {
        const saved = await client.updatePreferences({
          target: { environmentId },
          field: "activity",
          ...(result.value.connect ? { expected: result.value.connect } : {}),
          publishAgentActivity: desired.publish,
        });
        client.refreshState();
        if (saved._tag === "Failure") return failure(saved);
      }
      return { kind: "saved" };
    }

    if (
      !isScientConnectHostOn(status) ||
      status.phase !== "connected" ||
      !link?.linked ||
      link.linkRevoked ||
      (status.connect && !sameBinding(status.connect, link.connect))
    )
      return refused(msg("Scient Connect is not on yet."));
    if (
      operation === "activity" &&
      desired.publish &&
      (!accountId || link.cloudUserId !== accountId)
    )
      return refused(msg("Change the account on the computer before enabling Agent activity."));
    const saved = await client.updatePreferences({
      target: { environmentId },
      field: operation,
      ...(status.connect ? { expected: status.connect } : {}),
      publishAgentActivity: operation === "activity" ? desired.publish : link.publishAgentActivity,
      ...(operation === "webhooks" && desired.holdWebhooksWhileOffline !== undefined
        ? { holdWebhooksWhileOffline: desired.holdWebhooksWhileOffline }
        : {}),
    });
    client.refreshState();
    if (saved._tag === "Failure") return failure(saved);
    return { kind: "saved" };
  };
