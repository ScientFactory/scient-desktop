/**
 * Scient Connect on the desktop app's own computer, as its server reports it: whether it is on,
 * what setup is doing, and why it stopped. One status for every window; see ScientConnectHost on
 * the server. Servers that do not manage it (other computers, older versions) report null.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  reconcileCloudLink,
  type CloudLinkChange,
  type CloudLinkDesiredState,
} from "@t3tools/client-runtime/cloud-link";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { subscribe } from "@t3tools/client-runtime/rpc";
import {
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
  isAtomCommandInterrupted,
  runAtomCommand,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { AuthRelayReadScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientConnectHostStatus } from "@t3tools/contracts/scient/connectHost";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { msg } from "gt-react";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "~/connection/runtime";
import type { MessageResolver } from "~/i18n/messages";

const scientConnectHostStatus = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:scient-connect:status",
  subscribe: (_input: null) =>
    subscribe(WS_METHODS.scientConnectStatus, {}, { resubscribeOnCompleteAfter: "1 second" }),
});

export const authorizeScientConnect = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:scient-connect:authorize",
  tag: WS_METHODS.scientConnectAuthorize,
});

export const turnOffScientConnect = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:scient-connect:turn-off",
  tag: WS_METHODS.scientConnectTurnOff,
});

const NO_STATUS = Atom.make(AsyncResult.initial<ScientConnectHostStatus, never>());

const isOn = (status: ScientConnectHostStatus) => !status.off && status.block?.reason !== "revoked";

/** The choice this server keeps, or undefined where it leaves linking to clients. */
export const scientConnectSwitchedOnAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const result = get(scientConnectHostStatus({ environmentId, input: null }));
    if (AsyncResult.isInitial(result)) return "pending" as const;
    const status = Option.getOrNull(AsyncResult.value(result));
    return status?.managed === true ? isOn(status) : undefined;
  }),
);

/** A server older than this status refuses the request by name. */
const lacksHostStatus = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some(
    (reason) => reason._tag === "Die" && String(reason.defect).includes("Unknown request tag"),
  );

/** The computer's own Scient Connect status when its server manages it, otherwise null. */
export function useScientConnectHost(
  environmentId: EnvironmentId | null,
): ScientConnectHostStatus | null {
  const result = useAtomValue(
    environmentId === null ? NO_STATUS : scientConnectHostStatus({ environmentId, input: null }),
  );
  const status = Option.getOrNull(AsyncResult.value(result));
  return status?.managed === true ? status : null;
}

/**
 * What the person should know about Scient Connect on this computer, in a sentence, or null when
 * it is connected (then reachability says whether other devices get through).
 */
export function describeScientConnectHost(
  status: ScientConnectHostStatus,
  signedIn: boolean,
  resolve: MessageResolver,
): string | null {
  if (status.off) return resolve(msg("Scient Connect is off on this computer."));
  switch (status.phase) {
    case "connected":
      return null;
    case "idle":
    case "needs-authorization":
      return signedIn
        ? resolve(msg("Setting up Scient Connect…"))
        : resolve(
            msg("Sign in to make this computer reachable from your other devices and invites."),
          );
    case "installing":
      return status.installStage === "downloading"
        ? resolve(msg("Downloading what Scient Connect needs…"))
        : status.installStage === "verifying" || status.installStage === "validating"
          ? resolve(msg("Checking the download…"))
          : resolve(msg("Setting up Scient Connect…"));
    case "linking":
      return resolve(msg("Connecting this computer…"));
    case "waiting-to-retry":
      return status.retryReason
        ? resolve(
            msg`Scient Connect isn't set up yet; trying again shortly. ${{ reason: status.retryReason }}`,
          )
        : resolve(msg("Scient Connect isn't set up yet; trying again shortly."));
    case "blocked": {
      const block = status.block;
      if (block === undefined) return resolve(msg("Scient Connect could not be set up."));
      switch (block.reason) {
        case "limit":
          return resolve(
            msg`Your account already has ${{ count: block.maxTunnels }} computers on Scient Connect. Remove one to add this computer.`,
          );
        case "policy":
          return block.message;
        case "revoked":
          return resolve(
            msg("This computer was removed from Scient Connect. Turn it on to add it again."),
          );
        case "install":
          return resolve(
            msg`Scient Connect could not be installed on this computer. ${{ reason: block.message }}`,
          );
        case "failed":
          return resolve(msg`Scient Connect could not be set up. ${{ reason: block.message }}`);
      }
    }
  }
}

/** Whether setup has finished and only reachability is left to confirm. */
export const isScientConnectHostReady = (status: ScientConnectHostStatus): boolean =>
  !status.off && status.phase === "connected";

/**
 * What a signed-out window should know about this computer's Scient Connect. The window's own
 * sign-in can lapse while the computer stays linked with its own credentials, so a connected
 * computer says so rather than looking disconnected.
 */
export function describeScientConnectHostWhileSignedOut(
  status: ScientConnectHostStatus,
  resolve: MessageResolver,
): string | null {
  return isScientConnectHostReady(status)
    ? resolve(msg("This computer is still on Scient Connect."))
    : describeScientConnectHost(status, false, resolve);
}

/**
 * T3's `reconcileCloudLink` for the desktop's own computer: its server turns Scient Connect on
 * and off, so Off holds and no window links around it. Preferences are saved as T3 saves them.
 */
export async function reconcileScientConnectHost(
  input: {
    readonly environmentId: EnvironmentId;
    readonly host: ScientConnectHostStatus;
    readonly desired: CloudLinkDesiredState;
    readonly accountId: string | null | undefined;
  },
  client: {
    readonly resolve: MessageResolver;
    readonly canManageLink: () => boolean;
    readonly readClerkToken: () => Promise<string | null>;
    readonly authorize: (input: {
      readonly environmentId: EnvironmentId;
      readonly input: {
        readonly accountId: string;
        readonly token: string;
        readonly turnOn: boolean;
      };
    }) => Promise<AtomCommandResult<ScientConnectHostStatus, unknown>>;
    readonly turnOff: (input: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly token?: string };
    }) => Promise<AtomCommandResult<unknown, unknown>>;
    readonly updatePreferences: (input: {
      readonly target: { readonly environmentId: EnvironmentId };
      readonly publishAgentActivity: boolean;
      readonly holdWebhooksWhileOffline?: boolean;
    }) => Promise<AtomCommandResult<unknown, unknown>>;
    readonly refreshState: () => void;
    readonly refreshRelayEnvironments: () => Promise<AtomCommandResult<unknown, unknown>>;
    readonly onTunnelsChanged: () => void;
  },
): Promise<CloudLinkChange> {
  const { environmentId, host, desired, accountId } = input;
  const failure = (result: AtomCommandResult<unknown, unknown>): CloudLinkChange =>
    result._tag === "Success" || isAtomCommandInterrupted(result)
      ? { kind: "interrupted" }
      : { kind: "failed", cause: squashAtomCommandFailure(result) };
  const refused = (message: string): CloudLinkChange => ({
    kind: "failed",
    cause: new Error(message),
  });

  if (!client.canManageLink()) {
    return refused(
      client.resolve(
        msg("This connection needs permission to view and manage Scient Connect settings."),
      ),
    );
  }

  if (!desired.managedTunnel) {
    // The server unlinks here and, with a token, removes the computer from the account, all
    // under the same lock as Turn on, so a newer On from another window is never undone.
    const token = await settlePromise(client.readClerkToken);
    const result = await client.turnOff({
      environmentId,
      input: token._tag === "Success" && token.value ? { token: token.value } : {},
    });
    client.onTunnelsChanged();
    client.refreshState();
    await client.refreshRelayEnvironments();
    return result._tag === "Failure" ? failure(result) : { kind: "saved" };
  }

  if (!isOn(host) || host.phase !== "connected" || host.linkedAccountId !== accountId) {
    const token = await settlePromise(client.readClerkToken);
    if (token._tag === "Failure") return failure(token);
    if (!token.value || typeof accountId !== "string") {
      return refused(client.resolve(msg("Sign in to Scient Connect before enabling this.")));
    }
    const result = await client.authorize({
      environmentId,
      input: { accountId, token: token.value, turnOn: true },
    });
    client.onTunnelsChanged();
    client.refreshState();
    if (result._tag === "Failure") return failure(result);
    const status = result.value;
    if (status.phase === "blocked" && status.block?.reason === "limit") {
      return { kind: "tunnel-limit", maxTunnels: status.block.maxTunnels };
    }
    // Retrying in the background; Settings shows why and the switch stays usable.
    if (status.phase === "waiting-to-retry") return { kind: "interrupted" };
    if (status.phase !== "connected") {
      return refused(
        describeScientConnectHost(status, true, client.resolve) ??
          client.resolve(msg("Scient Connect is not on yet.")),
      );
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
}

/**
 * The status for a change made outside a component, null when the server does not manage it, or
 * undefined when it could not be read.
 */
async function readScientConnectHost(
  registry: AtomRegistry.AtomRegistry,
  atom: ReturnType<typeof scientConnectHostStatus>,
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

const quiet = { reportFailure: false } as const;

/** T3's link change, except on the desktop's own computer, where its server owns the switch. */
export const createScientConnectReconcile =
  (
    registry: AtomRegistry.AtomRegistry,
    statusAtom = (environmentId: EnvironmentId) =>
      scientConnectHostStatus({ environmentId, input: null }),
  ): typeof reconcileCloudLink =>
  async (input, client) => {
    const { environmentId, desired } = input;
    const host = await readScientConnectHost(registry, statusAtom(environmentId));
    if (host === undefined) {
      // Unlinking a computer that sets itself up would only make it link again.
      return {
        kind: "failed",
        cause: new Error(
          client.resolve(msg("Wait until the current Scient Connect settings can be read.")),
        ),
      };
    }
    if (host === null) return reconcileCloudLink(input, client);
    return reconcileScientConnectHost(
      {
        environmentId,
        host,
        desired,
        // The relay session is absent for a moment while the signed-in account is being set up.
        accountId:
          client.accountSwitch?.accountId ?? registry.get(managedRelaySessionAtom)?.accountId,
      },
      {
        ...client,
        canManageLink: () =>
          client.hasScope(AuthRelayReadScope) && client.hasScope(AuthRelayWriteScope),
        authorize: (change) => runAtomCommand(registry, authorizeScientConnect, change, quiet),
        turnOff: (change) => runAtomCommand(registry, turnOffScientConnect, change, quiet),
      },
    );
  };
