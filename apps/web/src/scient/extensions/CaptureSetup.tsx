import { AuthProvidersManageScope, type ServerProvider } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { Button } from "../../components/ui/button";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentScope } from "../../state/session";
import { AssistedProviderSetupHost } from "../providerConnection/AssistedProviderSetupHost";
import { MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import { providerLabel } from "./extensionsView";

function SetupInstance({ provider }: { readonly provider: ServerProvider }) {
  const gt = useGT();
  const { environmentId } = useExtensionsEnvironment();
  const displayName = providerLabel(provider);
  if (
    provider.enabled &&
    !provider.probePending &&
    provider.installed &&
    ((provider.auth.type === "chatgpt" && provider.auth.status === "authenticated") ||
      !provider.connection?.methods.some(
        (method) => method === "codex_browser" || method === "codex_device_code",
      ))
  ) {
    return (
      <div className="px-6 pb-4">
        <MutedLine>{gt`Check ${{ provider: displayName }} in Providers to connect your ChatGPT account.`}</MutedLine>
      </div>
    );
  }
  return (
    <AssistedProviderSetupHost
      surface="composer"
      environmentId={environmentId}
      provider={provider}
      displayName={displayName}
      confirmCodexAccountSwitch={() =>
        ensureLocalApi().dialogs.confirm(
          gt`Switch ${{ provider: displayName }} to ChatGPT? This can replace the current sign-in for other apps using the same Codex home.`,
        )
      }
    />
  );
}

/** No ChatGPT-backed Codex is ready yet. Stay on Capture as each setup step completes. */
export function CaptureSetup() {
  const { environmentId, providers, providerInventory } = useExtensionsEnvironment();
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const instances = providers.filter((provider) => provider.driver === "codex");
  if (providerInventory.readDenied) return <MutedLine>{providerInventory.errors[0]}</MutedLine>;
  return (
    <div className="grid min-w-0 gap-3">
      <MutedLine>
        <T>Capture needs Codex signed in with ChatGPT. The ChatGPT desktop app is optional.</T>
      </MutedLine>
      {canManage && instances.length > 0 ? (
        <div className="divide-y divide-border rounded-xl border bg-card">
          {instances.map((provider) => (
            <div key={JSON.stringify([environmentId, provider.instanceId])} className="pt-4">
              {instances.length > 1 ? (
                <div className="px-6 pb-2 text-sm font-medium">{providerLabel(provider)}</div>
              ) : null}
              <SetupInstance provider={provider} />
            </div>
          ))}
        </div>
      ) : null}
      <div>
        <Button size="sm" variant="ghost-muted" render={<Link to="/settings/providers" />}>
          <T>Open Providers</T>
        </Button>
      </div>
    </div>
  );
}
