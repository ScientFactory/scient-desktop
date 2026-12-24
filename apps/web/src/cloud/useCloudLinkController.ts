import { useAtomValue } from "@effect/atom-react";
import { useAuth } from "@clerk/react";
import { findErrorTraceId, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthRelayReadScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { useMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";

import { stackedThreadToast } from "../components/ui/toastHelpers";
import { relayFailureReason } from "./relayFailureReason";
import { relayEnvironmentDiscovery } from "../state/relay";
import {
  readEnvironmentCanConfigureRelay,
  readEnvironmentScope,
  useEnvironmentCanConfigureRelay,
} from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { isCloudEnvironmentLinkError } from "./linkEnvironment";
import { refreshManagedTunnelUsage } from "./managedRelayState";
import {
  linkEnvironment as linkEnvironmentAtom,
  // SCIENT-FORK:START
  switchEnvironmentAccount as switchEnvironmentAccountAtom,
  // SCIENT-FORK:END
  unlinkEnvironment as unlinkEnvironmentAtom,
  updateEnvironmentPreferences as updateEnvironmentPreferencesAtom,
} from "./linkEnvironmentAtoms";
import { readCachedCloudLinkState, useCloudLinkState } from "./cloudLinkState";
import { resolveRelayClerkTokenOptions } from "./publicConfig";
import { cloudChangeReplacesLink, isManagedTunnelActive } from "./t3ConnectState";
// SCIENT-FORK:START — scient/connect: the desktop's own computer is set up by its server.
import {
  authorizeScientConnect,
  describeScientConnectHost,
  turnOffScientConnect,
  useScientConnectHost,
} from "../scient/connect/connectHost";
// SCIENT-FORK:END

export interface CloudLinkDesiredState {
  readonly managedTunnel: boolean;
  readonly publish: boolean;
  readonly holdWebhooksWhileOffline?: boolean;
}

const isManagedRelayRequestFailedError = Schema.is(ManagedRelay.ManagedRelayRequestFailedError);
const isManagedRelayClientError = Schema.is(ManagedRelay.ManagedRelayClientError);

/** The account's tunnel cap when the relay refused a new tunnel for being at it. */
function tunnelLimitFromLinkFailure(cause: unknown): number | null {
  if (!isCloudEnvironmentLinkError(cause)) return null;
  const relayCause = cause.cause;
  if (!isManagedRelayRequestFailedError(relayCause)) return null;
  return relayCause.relayError?._tag === "RelayEnvironmentLinkLimitExceededError"
    ? relayCause.relayError.maxTunnels
    : null;
}

export function useCloudLinkController(environmentId: EnvironmentId | null) {
  const m = useMessages();
  // SCIENT-FORK:START — userId: the signed-in account a link must belong to.
  const { getToken, isSignedIn, userId } = useAuth();
  // SCIENT-FORK:END
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const linkEnvironment = useAtomCommand(linkEnvironmentAtom, {
    reportFailure: false,
  });
  // SCIENT-FORK:START
  const switchEnvironmentAccount = useAtomCommand(switchEnvironmentAccountAtom, {
    reportFailure: false,
  });
  // SCIENT-FORK:END
  const unlinkEnvironment = useAtomCommand(unlinkEnvironmentAtom, {
    reportFailure: false,
  });
  const updateEnvironmentPreferences = useAtomCommand(updateEnvironmentPreferencesAtom, {
    reportFailure: false,
  });
  const cloudLinkState = useCloudLinkState(environmentId);
  const relayEnvironments = useAtomValue(relayEnvironmentDiscovery.stateValueAtom).environments;
  const relayProviderKind = environmentId
    ? relayEnvironments.get(environmentId)?.environment.endpoint.providerKind
    : undefined;
  const [operationError, setOperationError] = useState<string | null>(null);
  const [tunnelLimit, setTunnelLimit] = useState<number | null>(null);
  // SCIENT-FORK:START — scient/connect: the desktop's own computer is set up by its server.
  const connectHost = useScientConnectHost(environmentId);
  const authorizeHost = useAtomCommand(authorizeScientConnect, { reportFailure: false });
  const turnOffHost = useAtomCommand(turnOffScientConnect, { reportFailure: false });
  // SCIENT-FORK:END

  const reportUpdateFailure = (cause: unknown, reason?: string) => {
    const message =
      thrownErrorMessage(cause, m) ?? m(msg("Could not update Scient Connect access."));
    const traceId = findErrorTraceId(cause);
    console.error("[t3-connect] Could not update Scient Connect", { message, traceId, cause });
    setOperationError(traceId ? m(msg`${{ message }} Trace ID: ${{ traceId }}`) : message);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not update Scient Connect")),
        description: reason ?? relayFailureReason(cause, m) ?? message,
        ...(traceId
          ? {
              actionProps: {
                children: m(msg("Copy trace ID")),
                onClick: () => void navigator.clipboard?.writeText(traceId),
              },
              actionVariant: "outline",
            }
          : {}),
        data: { hideCopyButton: true },
      }),
    );
  };

  const linkData = cloudLinkState.data;
  const linkRevoked = linkData?.linkRevoked ?? false;
  const managedTunnelActive = linkData ? isManagedTunnelActive(linkData, relayProviderKind) : false;
  const managedTunnelOutOfSync =
    linkData !== null && !managedTunnelActive && isManagedTunnelActive(linkData, undefined);
  const publishAgentActivity = cloudLinkState.data?.publishAgentActivity ?? false;
  const holdWebhooksWhileOffline = cloudLinkState.data?.holdWebhooksWhileOffline ?? false;
  const linked = !linkRevoked && (cloudLinkState.data?.linked ?? false);
  const canConfigureRelay = useEnvironmentCanConfigureRelay(environmentId);
  const needsRelayConfiguration = (desired: CloudLinkDesiredState) =>
    !canConfigureRelay &&
    linkData !== null &&
    cloudChangeReplacesLink(linkData, relayProviderKind, desired);

  const reconcileCloudState = async (desired: CloudLinkDesiredState): Promise<boolean> => {
    setOperationError(null);
    setTunnelLimit(null);
    const target = cloudLinkState.target;
    if (!target) {
      reportUpdateFailure(new Error(m(msg("Choose an environment first."))));
      return false;
    }
    const environmentId = target.environmentId;
    const canManageLink = () => {
      if (
        !readEnvironmentScope(environmentId, AuthRelayReadScope) ||
        !readEnvironmentScope(environmentId, AuthRelayWriteScope)
      ) {
        reportUpdateFailure(
          new Error(
            m(msg("This connection needs permission to view and manage Scient Connect settings.")),
          ),
        );
        return false;
      }
      return true;
    };
    const readLinkState = () => {
      const state = readCachedCloudLinkState(target);
      if (state === null) {
        reportUpdateFailure(
          new Error(m(msg("Wait until the current Scient Connect settings can be read."))),
        );
      }
      return state;
    };
    if (!canManageLink()) return false;
    // SCIENT-FORK:START — scient/connect: on the desktop's own computer its server turns Scient
    // Connect on and off, so Off holds and no window links around it. Preferences stay below.
    if (connectHost !== null) {
      const hostOn = !connectHost.off && connectHost.block?.reason !== "revoked";
      if (!desired.managedTunnel) {
        // The server unlinks here and, with a token, removes the computer from the account, all
        // under the same lock as Turn on, so a newer On from another window is never undone.
        const token = await settlePromise(() => getToken(resolveRelayClerkTokenOptions()));
        const result = await turnOffHost({
          environmentId,
          input: token._tag === "Success" && token.value ? { token: token.value } : {},
        });
        refreshManagedTunnelUsage();
        cloudLinkState.refresh();
        await refreshRelayEnvironments();
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) {
            reportUpdateFailure(squashAtomCommandFailure(result));
          }
          return false;
        }
        return true;
      }
      if (!hostOn || connectHost.phase !== "connected" || connectHost.linkedAccountId !== userId) {
        const token = await settlePromise(() => getToken(resolveRelayClerkTokenOptions()));
        if (token._tag === "Failure" || !token.value || typeof userId !== "string") {
          reportUpdateFailure(
            token._tag === "Failure"
              ? squashAtomCommandFailure(token)
              : new Error("Sign in to Scient Connect before enabling this."),
          );
          return false;
        }
        const result = await authorizeHost({
          environmentId,
          input: { accountId: userId, token: token.value, turnOn: true },
        });
        refreshManagedTunnelUsage();
        cloudLinkState.refresh();
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result))
            reportUpdateFailure(squashAtomCommandFailure(result));
          return false;
        }
        const status = result.value;
        if (status.phase === "blocked" && status.block?.reason === "limit") {
          setTunnelLimit(status.block.maxTunnels);
          return false;
        }
        // Retrying in the background; Settings shows why and the switch stays usable.
        if (status.phase === "waiting-to-retry") return false;
        if (status.phase !== "connected") {
          reportUpdateFailure(
            new Error(
              describeScientConnectHost(status, true, m) ?? m(msg("Scient Connect is not on yet.")),
            ),
          );
          return false;
        }
      }
      const prefResult = await updateEnvironmentPreferences({
        target,
        publishAgentActivity: desired.publish,
        ...(desired.holdWebhooksWhileOffline === undefined
          ? {}
          : { holdWebhooksWhileOffline: desired.holdWebhooksWhileOffline }),
      });
      if (prefResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(prefResult)) {
          reportUpdateFailure(squashAtomCommandFailure(prefResult));
        }
        cloudLinkState.refresh();
        return false;
      }
      cloudLinkState.refresh();
      const refreshResult = await refreshRelayEnvironments();
      if (refreshResult._tag === "Failure" && !isAtomCommandInterrupted(refreshResult)) {
        reportUpdateFailure(squashAtomCommandFailure(refreshResult));
        return false;
      }
      return true;
    }
    // SCIENT-FORK:END
    const wantsLink = desired.managedTunnel || desired.publish;
    if (wantsLink && readLinkState() === null) return false;
    const tokenResult = await settlePromise(() => getToken(resolveRelayClerkTokenOptions()));
    if (!canManageLink()) return false;

    // A failed mutation may have partially applied, so refresh server state on every exit.
    if (!wantsLink) {
      // Unlink needs no relay token; failed token reads must still allow it.
      const unlinkResult = await unlinkEnvironment({
        target,
        clerkToken: tokenResult._tag === "Success" ? (tokenResult.value ?? null) : null,
      });
      refreshManagedTunnelUsage();
      if (unlinkResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(unlinkResult)) {
          const cause = squashAtomCommandFailure(unlinkResult);
          // Only the relay delete fails with a relay error, and it runs after the local unlink.
          const relayKeptLink =
            isCloudEnvironmentLinkError(cause) && isManagedRelayClientError(cause.cause);
          reportUpdateFailure(
            cause,
            relayKeptLink
              ? m(
                  msg(
                    "Disconnected here, but Scient Connect still lists it. Remove it in Account.",
                  ),
                )
              : undefined,
          );
        }
        cloudLinkState.refresh();
        await refreshRelayEnvironments();
        return false;
      }
    } else {
      const currentLinkState = readLinkState();
      if (currentLinkState === null) return false;
      if (tokenResult._tag === "Failure") {
        reportUpdateFailure(squashAtomCommandFailure(tokenResult));
        return false;
      }
      const clerkToken = tokenResult.value;
      if (!clerkToken) {
        reportUpdateFailure(new Error(m(msg("Sign in to Scient Connect before enabling this."))));
        return false;
      }
      // SCIENT-FORK:START — account switch
      // Turning Scient Connect on while this environment is linked to another account (another
      // sign-in, or the development account older builds used) moves it to the signed-in account;
      // the server refuses a link over another account's. Edits that turn nothing on keep it.
      const switchAccount =
        currentLinkState.linked &&
        typeof userId === "string" &&
        currentLinkState.cloudUserId !== null &&
        currentLinkState.cloudUserId !== userId &&
        ((desired.managedTunnel && !isManagedTunnelActive(currentLinkState, relayProviderKind)) ||
          (desired.publish && !currentLinkState.publishAgentActivity));
      // SCIENT-FORK:END
      if (
        // SCIENT-FORK:START
        switchAccount ||
        // SCIENT-FORK:END
        cloudChangeReplacesLink(currentLinkState, relayProviderKind, desired)
      ) {
        if (!readEnvironmentCanConfigureRelay(environmentId)) {
          reportUpdateFailure(
            new Error(
              m(
                msg(
                  "This connection needs the relay configuration permission to configure Scient Connect.",
                ),
              ),
            ),
          );
          return false;
        }
        // SCIENT-FORK:START
        const linkResult = await (switchAccount ? switchEnvironmentAccount : linkEnvironment)({
          // SCIENT-FORK:END
          target,
          clerkToken,
          mode: desired.managedTunnel ? "managed" : "publish_only",
        });
        // Any link attempt can change the account's tunnel count.
        refreshManagedTunnelUsage();
        if (linkResult._tag === "Failure") {
          if (!isAtomCommandInterrupted(linkResult)) {
            const cause = squashAtomCommandFailure(linkResult);
            // The caller shows an upgrade prompt instead of an error.
            const limit = tunnelLimitFromLinkFailure(cause);
            if (limit === null) reportUpdateFailure(cause);
            else setTunnelLimit(limit);
          }
          cloudLinkState.refresh();
          return false;
        }
      }
      if (!canManageLink() || readLinkState() === null) {
        cloudLinkState.refresh();
        return false;
      }
      const prefResult = await updateEnvironmentPreferences({
        target,
        publishAgentActivity: desired.publish,
        ...(desired.holdWebhooksWhileOffline === undefined
          ? {}
          : { holdWebhooksWhileOffline: desired.holdWebhooksWhileOffline }),
      });
      if (prefResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(prefResult)) {
          reportUpdateFailure(squashAtomCommandFailure(prefResult));
        }
        cloudLinkState.refresh();
        return false;
      }
    }

    cloudLinkState.refresh();
    const refreshResult = await refreshRelayEnvironments();
    if (refreshResult._tag === "Failure" && !isAtomCommandInterrupted(refreshResult)) {
      reportUpdateFailure(squashAtomCommandFailure(refreshResult));
      return false;
    }
    return true;
  };

  return {
    isSignedIn,
    linkState: cloudLinkState,
    linked,
    linkRevoked,
    managedTunnelActive,
    managedTunnelOutOfSync,
    publishAgentActivity,
    holdWebhooksWhileOffline,
    operationError,
    tunnelLimit,
    needsRelayConfiguration,
    reconcileCloudState,
  };
}
