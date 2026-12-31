import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
import { useGT } from "gt-react";
import { useState } from "react";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironmentQuery } from "~/state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { extensionsInventory } from "../extensions/extensionsState";
import { ManageConnectorsLink } from "../extensions/ConnectorRecoveryAction";
import { ProviderSignInButton } from "../providerConnection/ProviderSignInButton";
import { mergeProfiles, signedOutAgents, unlistedProfiles } from "./accountsView";
import { connectionRepairs, browserProfileTarget } from "./accountContinuity";

export function useConnectionReview(environmentId: EnvironmentId, snapshot: AccountsSnapshot) {
  // These subscriptions are shared with AccountsPage. Never probe a service to render the list.
  const inventory = useEnvironmentQuery(extensionsInventory({ environmentId, input: {} }));
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const permitted = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const listed = mergeProfiles(
    useClientSettings((settings) => settings.browserProfiles),
    snapshot.profiles,
  );
  const repairs = connectionRepairs(
    snapshot,
    [...listed, ...unlistedProfiles(snapshot, listed)].filter(({ record }) => !record.unavailable),
    inventory.error ? [] : (inventory.data?.connectors ?? []),
  );
  const agents = canRead && permitted ? signedOutAgents(providers) : [];
  return {
    ...repairs,
    agents,
    total: agents.length + repairs.connectors.length + repairs.google.length,
  };
}

/** Health observations never grant access or restart a job. Each feature owns its repair. */
export function ConnectionReview({
  environmentId,
  review,
  canWrite,
}: {
  environmentId: EnvironmentId;
  review: ReturnType<typeof useConnectionReview>;
  canWrite: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <SettingsRow
        compactControl
        title={gt`Connections to review`}
        control={
          <Button
            variant="ghost-muted"
            size="xs"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? gt`Hide` : gt`Review (${{ count: review.total }})`}
          </Button>
        }
      />
      {expanded ? (
        <>
          {review.agents.map((provider) => {
            const displayName =
              provider.displayName ??
              PROVIDER_DISPLAY_NAMES[provider.driver as keyof typeof PROVIDER_DISPLAY_NAMES] ??
              provider.driver;
            return (
              <SettingsRow
                compactControl
                key={provider.instanceId}
                title={displayName}
                description={gt`Signed out`}
                control={
                  canWrite ? (
                    <ProviderSignInButton
                      appearance="reconnect"
                      environmentId={environmentId}
                      provider={provider}
                      displayName={displayName}
                    />
                  ) : null
                }
              />
            );
          })}
          {review.connectors.map((connector) => (
            <SettingsRow
              compactControl
              key={connector.connectorId}
              title={[connector.displayName, connector.accountLabel].filter(Boolean).join(" · ")}
              description={
                connector.status === "needs-credential" ? gt`Credential needed` : gt`Sign-in needed`
              }
              control={
                <ManageConnectorsLink
                  environmentId={environmentId}
                  connectorId={connector.connectorId}
                  asButton
                />
              }
            />
          ))}
          {review.google.map(({ profile, missing }) => (
            <SettingsRow
              compactControl
              key={profile.id}
              title={gt`Google · ${{ profile: profile.name }}`}
              description={gt`Signed out · ${{ addresses: missing.join(", ") }}`}
              control={
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const row = document.getElementById(
                      browserProfileTarget(environmentId, profile.id),
                    );
                    row?.focus({ preventScroll: true });
                    row?.scrollIntoView({ block: "center" });
                  }}
                >{gt`Show profile`}</Button>
              }
            />
          ))}
        </>
      ) : null}
    </>
  );
}
