/**
 * Scient Connect on the desktop app's own computer, as its server reports it: whether it is on,
 * what setup is doing, and why it stopped. One status for every window; see ScientConnectHost on
 * the server. Servers that do not manage it (other computers, older versions) report null.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  createScientConnectHost,
  createScientConnectReconcile as createReconcile,
} from "@t3tools/client-runtime/scient-connect-host";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientConnectHostStatus } from "@t3tools/contracts/scient/connectHost";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { msg } from "gt-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "~/connection/runtime";
import type { MessageResolver } from "~/i18n/messages";

const scientConnectHost = createScientConnectHost(connectionAtomRuntime);

export const connectAdmissionAtom = scientConnectHost.admissionAtom;
export const canTurnOffAtom = scientConnectHost.turnOff.permissionAtom;
export const scientConnectSwitchedOnAtom = scientConnectHost.switchedOnAtom;

/** The computer takes a sign-in only from its own desktop app; it refuses other windows. */
export const authorizeScientConnect = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:scient-connect:authorize",
  tag: WS_METHODS.scientConnectAuthorize,
});

const NO_STATUS = Atom.make(AsyncResult.initial<ScientConnectHostStatus, never>());

/** The computer's own Scient Connect status when its server manages it, otherwise null. */
export function useScientConnectHost(
  environmentId: EnvironmentId | null,
): ScientConnectHostStatus | null {
  const result = useAtomValue(
    environmentId === null ? NO_STATUS : scientConnectHost.statusAtom(environmentId),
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
  if (status.off && status.shutdown === "saved")
    return resolve(msg("This computer saved Off. It may still be reachable."));
  if (status.off && status.shutdown === "failed")
    return resolve(msg("Scient couldn’t save Off. This computer may reconnect after restarting."));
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

/** The shared link change, with this window's sign-in to turn a computer on. */
export const createScientConnectReconcile = (
  registry: AtomRegistry.AtomRegistry,
  statusAtom = scientConnectHost.statusAtom,
) =>
  createReconcile(registry, {
    statusAtom,
    outcome: scientConnectHost.outcome,
    turnOff: scientConnectHost.turnOff,
    turnOn: {
      authorize: authorizeScientConnect,
      describe: (status, resolve) => describeScientConnectHost(status, true, resolve),
    },
  });
