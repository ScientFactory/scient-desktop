import type { ConnectorId, ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState, type KeyboardEvent, type MouseEvent } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  observeCredentialRepair,
  type CredentialRepairPrompt,
  type CredentialRepairSurface,
} from "../analytics/accountBrowserAnalytics";
import { connectorRepairPrompt, openingOutcome } from "../accounts/credentialRepair";
import { extensionsInventory, startConnectorSignIn } from "./extensionsState";
import { callbackOriginOf } from "./extensionsView";
import { openAuthorizationPage } from "./openAuthorizationPage";

const stopRowToggle = (event: KeyboardEvent<HTMLElement>) => event.stopPropagation();

const CONNECTOR_LOOKUP_TOOL = /(?:^|[_.\s·/])scient_connector_check$/u;

/** The connector a Scient lookup or check named, under every provider's tool spelling. */
export function connectorRecoveryTarget(toolName: string | null, input: unknown): string | null {
  if (toolName === null || !CONNECTOR_LOOKUP_TOOL.test(toolName)) return null;
  if (typeof input !== "object" || input === null || !("connector" in input)) return null;
  const raw = (input as { readonly connector?: unknown }).connector;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Starts a Scient connector's own sign-in and opens its page; falls back to Settings when blocked. */
export function ConnectorSignInButton({
  environmentId,
  connectorId,
  displayName,
  surface = "composer",
  fallbackToManage = false,
  asButton = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly connectorId: ConnectorId;
  readonly displayName: string;
  readonly surface?: CredentialRepairSurface;
  readonly fallbackToManage?: boolean;
  /** Among a settings row's buttons, rather than inline in a line of text. */
  readonly asButton?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const canSignIn = useAtomValue(startConnectorSignIn.permissionAtom(environmentId));
  const callbackOrigin = callbackOriginOf(useEnvironmentHttpBaseUrl(environmentId));
  const runSignIn = useAtomCommand(startConnectorSignIn, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const connector = useEnvironmentQuery(
    extensionsInventory({ environmentId, input: {} }),
  ).data?.connectors.find((item) => item.connectorId === connectorId);
  if (!canSignIn || callbackOrigin === null)
    return fallbackToManage ? (
      <ManageConnectorsLink environmentId={environmentId} connectorId={connectorId} />
    ) : null;

  const signIn = async () => {
    setBusy(true);
    const open = () =>
      openAuthorizationPage(async () => {
        const result = await runSignIn({ environmentId, input: { connectorId, callbackOrigin } });
        if (result._tag === "Success") return result.value.authorizationUrl;
        toastManager.add({
          type: "error",
          title: gt`Couldn't start sign-in`,
          description: formatEnvironmentQueryError(result.cause, m),
        });
        return null;
      });
    // Offered only for a connector that needs its sign-in: always a repair.
    const repair: CredentialRepairPrompt = (connector &&
      connectorRepairPrompt(connector, surface)) ?? {
      surface,
      credentialKind: "connector",
    };
    const opening = await observeCredentialRepair(
      environmentId,
      repair,
      "reconnect",
      open,
      (opened) => openingOutcome(opened.outcome),
    ).finally(() => setBusy(false));
    if (opening.outcome === "blocked") {
      toastManager.add({
        type: "warning",
        title: gt`Open Settings → Extensions to finish signing in to ${{ name: displayName }}`,
      });
    }
  };

  const props = {
    "aria-label": gt`Sign in to ${{ name: displayName }}`,
    disabled: busy,
    onClick: (event: MouseEvent<HTMLElement>) => {
      event.stopPropagation();
      void signIn();
    },
    onKeyDown: stopRowToggle,
    children: busy ? <T>Opening…</T> : <T>Sign in</T>,
  };
  return asButton ? <Button size="xs" {...props} /> : <InlineButton {...props} />;
}

/** Keep recovery on the machine and connector that reported the issue. */
export function ManageConnectorsLink({
  environmentId,
  connectorId,
  asButton = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly connectorId: ConnectorId;
  readonly asButton?: boolean;
}) {
  const link = {
    to: "/settings/extensions/item/connector/$connectorId",
    params: { connectorId },
    search: { machine: environmentId },
  } as const;
  if (asButton)
    return (
      <Button size="xs" variant="outline" render={<Link {...link} />}>
        <T>Manage</T>
      </Button>
    );
  return (
    <Link
      {...link}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={stopRowToggle}
      className="shrink-0 text-xs text-primary underline-offset-2 hover:underline"
    >
      <T>Manage</T>
    </Link>
  );
}

/** The repair a connector needs: its sign-in, or its page for a key or to turn it on. */
function ConnectorRepair({
  environmentId,
  connector,
  surface,
  asButton = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly connector: ConnectorSummary;
  readonly surface?: CredentialRepairSurface;
  readonly asButton?: boolean;
}) {
  if (connector.enabled && connector.status === "needs-auth" && connector.auth.type === "oauth") {
    return (
      <ConnectorSignInButton
        environmentId={environmentId}
        connectorId={connector.connectorId}
        displayName={connector.displayName}
        asButton={asButton}
        {...(surface ? { surface } : {})}
      />
    );
  }
  if (!connector.enabled || connector.status === "needs-credential") {
    return (
      <ManageConnectorsLink
        environmentId={environmentId}
        connectorId={connector.connectorId}
        asButton={asButton}
      />
    );
  }
  return null;
}

/**
 * Recovery for an attributable Scient connector lookup or check row, resolved against the
 * server's own inventory rather than the tool's output.
 */
export function ConnectorRecoveryAction({
  environmentId,
  connectorName,
}: {
  readonly environmentId: EnvironmentId;
  readonly connectorName: string;
}) {
  const inventory = useEnvironmentQuery(extensionsInventory({ environmentId, input: {} })).data;
  const needle = connectorName.toLowerCase();
  const connector =
    inventory?.connectors.find((item) => item.serverName.toLowerCase() === needle) ??
    inventory?.connectors.find((item) => item.displayName.toLowerCase() === needle);
  return connector ? <ConnectorRepair environmentId={environmentId} connector={connector} /> : null;
}

/** The same recovery for the connector a Needs you entry names. */
export function ConnectorNeedRepair({
  environmentId,
  connectorId,
}: {
  readonly environmentId: EnvironmentId;
  readonly connectorId: string;
}) {
  const connector = useEnvironmentQuery(
    extensionsInventory({ environmentId, input: {} }),
  ).data?.connectors.find((item) => item.connectorId === connectorId);
  return connector ? (
    <ConnectorRepair
      environmentId={environmentId}
      connector={connector}
      surface="needs_you"
      asButton
    />
  ) : null;
}
