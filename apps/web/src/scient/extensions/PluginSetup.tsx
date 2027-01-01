import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { ServerProvider } from "@t3tools/contracts/server";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { Button } from "../../components/ui/button";
import { useEnvironmentScope } from "../../state/session";
import { AgentRow } from "./AgentRow";
import { MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import { providerLabel } from "./extensionsView";

/** Agent setup belongs to the selected instance in Providers. Never change accounts here. */
export function AgentSetupLink({ provider }: { readonly provider: ServerProvider }) {
  const gt = useGT();
  const { environmentId } = useExtensionsEnvironment();
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  if (!canManage) return null;
  return (
    <Button
      size="sm"
      variant="ghost-primary"
      aria-label={gt`Set up ${{ agent: providerLabel(provider) }}`}
      render={
        <Link
          to="/settings/providers"
          search={{ machine: environmentId, instanceId: provider.instanceId }}
        />
      }
    >
      <T>Set up</T>
    </Button>
  );
}

/** Shown only when no existing agent can add or manage this plugin. */
export function PluginSetup({
  candidates,
  requiredAgent,
}: {
  readonly candidates: readonly ServerProvider[];
  readonly requiredAgent?: string | undefined;
}) {
  const gt = useGT();
  const { environmentId, providerInventory } = useExtensionsEnvironment();
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  if (providerInventory.readDenied) return <MutedLine>{providerInventory.errors[0]}</MutedLine>;
  if (!canManage)
    return (
      <MutedLine>
        <T>This connection cannot manage agents.</T>
      </MutedLine>
    );
  if (!candidates.length)
    return (
      <Link
        className="text-sm text-primary hover:underline"
        to="/settings/providers"
        search={{ machine: environmentId }}
      >
        {requiredAgent ? gt`Set up ${{ agent: requiredAgent }}` : gt`Set up an agent`}
      </Link>
    );
  const status = (provider: ServerProvider) => {
    if (!provider.enabled) return gt`Turned off`;
    if (provider.probePending) return gt`Checking…`;
    if (!provider.installed) return gt`Not installed`;
    if (
      provider.driver === "codex" &&
      (provider.auth.status !== "authenticated" || provider.auth.type !== "chatgpt")
    )
      return gt`Sign in with ChatGPT`;
    return gt`Unavailable`;
  };
  const enabled = candidates.filter((item) => item.enabled);
  const choices = enabled.length ? enabled : candidates;
  return (
    <div className="divide-y divide-border rounded-xl border bg-card">
      {choices.map((provider) => (
        <AgentRow
          key={provider.instanceId}
          route={{ driver: provider.driver, label: providerLabel(provider) }}
          iconUrl={provider.iconUrl}
          lines={<span className="block text-xs text-muted-foreground">{status(provider)}</span>}
          action={<AgentSetupLink provider={provider} />}
        />
      ))}
    </div>
  );
}
