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
import { isLostTransportCause, subscribe } from "./rpc/client.ts";
import {
  type AtomCommand,
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
  isAtomCommandInterrupted,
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

/**
 * Whether the computer reports Off, for a request whose answer was lost with the tunnel. It says so
 * before it closes the tunnel, or once this client reaches it another way.
 */
const confirmsOff = <E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<ScientConnectHostStatus, E>>,
  before: ScientConnectHostStatus,
): Promise<boolean> =>
  Effect.runPromise(
    AtomRegistry.toStream(registry, atom).pipe(
      Stream.filter((read) => {
        const status = Option.getOrNull(AsyncResult.value(read));
        // One that was off already but still linked confirms nothing until its link is gone.
        return status?.off === true && (!before.off || status.linkedAccountId === null);
      }),
      Stream.runHead,
      Effect.timeoutOption("10 seconds"),
      Effect.map((read) => Option.isSome(Option.flatten(read))),
    ),
  );

type HostCommand<Input> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: Input },
  ScientConnectHostStatus,
  unknown
>;

export interface ScientConnectHostClient<E> {
  readonly statusAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<ScientConnectHostStatus, E>>;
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
    const status = await readScientConnectHost(registry, host.statusAtom(environmentId));
    if (status === undefined) {
      // Unlinking a computer that sets itself up would only make it link again.
      return refused(msg("Wait until the current Scient Connect settings can be read."));
    }
    if (status === null) return reconcileCloudLink(input, client);

    if (!desired.managedTunnel) {
      if (status.off && (desired.publish || desired.holdWebhooksWhileOffline !== undefined)) {
        // Another setting of a link that Off could not remove yet, which this is not asking for.
        return refused(msg("Scient Connect is not on yet."));
      }
      // The server unlinks here and, with a token, removes the computer from the account, all
      // under the same lock as Turn on, so a newer On from another window is never undone.
      const token = await settlePromise(client.readClerkToken);
      const result = await runAtomCommand(
        registry,
        host.turnOff,
        {
          environmentId,
          input: token._tag === "Success" && token.value ? { token: token.value } : {},
        },
        quiet,
      );
      client.onTunnelsChanged();
      client.refreshState();
      await client.refreshRelayEnvironments();
      if (result._tag === "Success") return { kind: "saved" };
      // Off closes the tunnel this client came through, often before the answer gets out.
      if (input.throughTunnel !== true || !isLostTransportCause(result.cause)) {
        return failure(result);
      }
      return (await confirmsOff(registry, host.statusAtom(environmentId), status))
        ? { kind: "saved" }
        : refused(
            msg(
              "The computer didn't confirm that Scient Connect is off. Check it on the computer.",
            ),
          );
    }

    const isOn = isScientConnectHostOn(status);
    const accountId = client.accountSwitch?.accountId;
    const { turnOn } = host;
    if (turnOn === undefined) {
      // Settings of the link it has need no new one, whatever setup is still doing.
      const link = client.readState();
      if (link === null) {
        return refused(msg("Wait until the current Scient Connect settings can be read."));
      }
      if (!isOn || !link.linked || link.linkRevoked === true) {
        return refused(msg("Scient Connect is not on yet."));
      }
      if (desired.publish && !link.publishAgentActivity) {
        if (typeof accountId !== "string") {
          return refused(msg("Sign in to Scient Connect before enabling this."));
        }
        // Activity goes to the account the computer is linked to.
        if (link.cloudUserId !== accountId) {
          return refused(
            msg(
              "The computer is linked to another Scient Connect account. Change the account on the computer.",
            ),
          );
        }
      }
    } else {
      if (!isOn || status.phase !== "connected" || status.linkedAccountId !== accountId) {
        const token = await settlePromise(client.readClerkToken);
        if (token._tag === "Failure") return failure(token);
        if (!token.value || typeof accountId !== "string") {
          return refused(msg("Sign in to Scient Connect before enabling this."));
        }
        const result = await runAtomCommand(
          registry,
          turnOn.authorize,
          { environmentId, input: { accountId, token: token.value, turnOn: true } },
          quiet,
        );
        client.onTunnelsChanged();
        client.refreshState();
        if (result._tag === "Failure") return failure(result);
        const { phase, block } = result.value;
        if (phase === "blocked" && block?.reason === "limit") {
          return { kind: "tunnel-limit", maxTunnels: block.maxTunnels };
        }
        // Retrying in the background; Settings shows why and the switch stays usable.
        if (phase === "waiting-to-retry") return { kind: "interrupted" };
        if (phase !== "connected") {
          return refused(
            turnOn.describe(result.value, client.resolve) ?? msg("Scient Connect is not on yet."),
          );
        }
      }
    }

    const saved = await client.updatePreferences({
      target: { environmentId },
      publishAgentActivity: desired.publish,
      ...(desired.holdWebhooksWhileOffline === undefined
        ? {}
        : { holdWebhooksWhileOffline: desired.holdWebhooksWhileOffline }),
    });
    client.refreshState();
    if (saved._tag === "Failure") return failure(saved);
    const refreshed = await client.refreshRelayEnvironments();
    return refreshed._tag === "Failure" && !isAtomCommandInterrupted(refreshed)
      ? failure(refreshed)
      : { kind: "saved" };
  };
