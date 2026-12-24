import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { ProviderStoreEntry } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider, ServerProviderPlugin } from "@t3tools/contracts/server";
import { T, useGT, Var } from "gt-react";
import { PlusIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { ensureLocalApi } from "../../localApi";
import { useAtomCommand } from "../../state/use-atom-command";
import { useActionLock, useProviderPluginActions } from "./extensionActions";
import { AgentSetupLink } from "./PluginSetup";
import { PrimaryAction } from "./ExtensionDetailPages";
import { ActionFeedback } from "./ExtensionItems";
import { MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import { actOnProviderPlugin } from "./extensionsState";
import {
  codexStoreReady,
  installedStorePlugin,
  providerAvailable,
  storeInstallTarget,
} from "./extensionsView";

/**
 * The agents reading one store; Claude's marketplaces serve Claude and Scient Agent alike, while
 * Codex's store and the Antigravity Marketplace each serve their own agent.
 */
export function storeProviders(
  providers: ReadonlyArray<ServerProvider>,
  store: ProviderStoreEntry["kind"],
): ReadonlyArray<ServerProvider> {
  if (store === "codex") return providers.filter(codexStoreReady);
  const available = providers.filter(providerAvailable);
  // Claude first: its instance installs a shared plugin for Scient Agent too.
  return store === "shared"
    ? [
        ...available.filter((provider) => provider.driver === "claudeAgent"),
        ...available.filter((provider) => provider.driver === "scient"),
      ]
    : available.filter((provider) => provider.driver === store);
}

/**
 * Antigravity's partner catalog lists plugins other developers make; Google's own are not. An
 * entry known only by id (a service page's route) says which catalog listed it.
 */
export function isThirdPartyPlugin(
  entry: Pick<ProviderStoreEntry, "kind" | "id" | "publisherType">,
) {
  return (
    entry.kind === "antigravity" &&
    (entry.publisherType === "third-party" || entry.id.endsWith("@antigravity-plugins-partners"))
  );
}

function useThirdPartyNoticeText(publisher: string | undefined) {
  const gt = useGT();
  return publisher
    ? gt`${{ developer: publisher }} makes this plugin, not Google. It can run its own code and connect to ${{ developer: publisher }}’s services. Add it only if you trust ${{ developer: publisher }}.`
    : gt`A third-party developer makes this plugin, not Google. It can run its own code and connect to that developer’s services. Add it only if you trust them.`;
}

export function ThirdPartyNotice({ entry }: { readonly entry: ProviderStoreEntry }) {
  return <MutedLine>{useThirdPartyNoticeText(entry.publisher)}</MutedLine>;
}

/**
 * agy loads a plugin's MCP servers only once they are signed in through its own plugin manager,
 * which Scient can't drive; its chats here get the skills until then. Said before Add too, so
 * nobody adds it expecting the connection.
 */
export function needsAntigravityConnectionSignIn(entry: ProviderStoreEntry) {
  return entry.kind === "antigravity" && entry.includes.includes("MCP servers");
}

export function AntigravityConnectionSignIn({ entry }: { readonly entry: ProviderStoreEntry }) {
  return (
    <MutedLine>
      <T>
        Its connection to <Var>{entry.displayName}</Var> signs in only in Antigravity’s own plugin
        manager (run <code>agy</code>, open <code>/plugin</code>), which Scient can’t open yet, so
        Scient chats use its skills.
      </T>
    </MutedLine>
  );
}

/**
 * Installs a store entry into the agent that keeps it: a Claude plugin for Scient Agent goes into
 * a Claude instance, whose plugins Scient Agent loads. Every Add, from a list, a plugin page or a
 * service page, shows a third-party plugin's notice first.
 */
export function useStoreInstall(
  provider: ServerProvider,
  entry: Pick<ProviderStoreEntry, "kind" | "id"> &
    Partial<Pick<ProviderStoreEntry, "publisher" | "publisherType">>,
  refresh: () => void,
) {
  const { environmentId, providers } = useExtensionsEnvironment();
  const target = storeInstallTarget(provider, entry.kind, providers) ?? provider;
  const ready =
    entry.kind !== "codex" ||
    providers.some((item) => item.instanceId === target.instanceId && codexStoreReady(item));
  const plugin = installedStorePlugin(target, entry.id);
  const allowed = useAtomValue(actOnProviderPlugin.permissionAtom(environmentId));
  const act = useAtomCommand(actOnProviderPlugin);
  const lock = useActionLock(JSON.stringify(["store", provider.instanceId, entry.id]));
  const notice = useThirdPartyNoticeText(entry.publisher);
  const gt = useGT();
  return {
    target,
    plugin,
    allowed: allowed && ready,
    lock,
    install: () =>
      void (async () => {
        if (!ready) return;
        if (isThirdPartyPlugin(entry) && !(await ensureLocalApi().dialogs.confirm(notice))) return;
        // Codex allows 35s each for checking, installing and verifying, then 30s for
        // inventory. Also bound the wait for a reply on an otherwise live connection.
        const deadline = target.driver === "codex" ? AbortSignal.timeout(3 * 60_000) : undefined;
        const outcome = await lock.run("install", async () => {
          const result = await act(
            {
              environmentId,
              input: {
                instanceId: target.instanceId,
                action: {
                  type: "install",
                  entryId: entry.id,
                  ...(entry.kind === "shared" && target.instanceId !== provider.instanceId
                    ? { sourceInstanceId: provider.instanceId }
                    : {}),
                },
              },
            },
            { signal: deadline },
          );
          refresh();
          return result;
        });
        if (outcome && deadline?.aborted && isAtomCommandInterrupted(outcome)) {
          lock.setError(gt`Codex didn’t confirm the install. Check Installed before trying again.`);
        }
      })(),
  };
}

export function StoreInstall({
  provider,
  entry,
  refresh,
  compact = false,
}: {
  readonly provider: ServerProvider;
  readonly entry: ProviderStoreEntry;
  readonly refresh: () => void;
  /** In a list under the store's own heading: "Add" and "Remove", the agent goes without saying. */
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const { target, plugin, allowed, lock, install } = useStoreInstall(provider, entry, refresh);
  const installed = entry.installed || plugin !== undefined;
  if (entry.storeUnavailable && !installed) return <AgentSetupLink provider={provider} />;
  if (installed && plugin?.canUninstall)
    return <StoreRemove provider={target} plugin={plugin} refresh={refresh} compact={compact} />;
  if (compact && installed)
    return (
      <span className="text-sm text-muted-foreground">
        <T>Added</T>
      </span>
    );
  return (
    <>
      <PrimaryAction
        icon={PlusIcon}
        disabled={!allowed || lock.locked || installed || Boolean(entry.disabledReason)}
        onClick={install}
      >
        {lock.busy
          ? gt`Adding…`
          : compact
            ? gt({ context: "verb, adds an extension" })`Add`
            : installed
              ? gt`Added`
              : target.driver === "codex"
                ? gt`Add to Codex`
                : target.driver === "antigravity"
                  ? gt`Add to Antigravity`
                  : target.driver === "claudeAgent"
                    ? gt`Add to Claude Code`
                    : gt`Add to Scient Agent`}
      </PrimaryAction>
      {installed ? (
        <MutedLine>
          {target.displayName === undefined ? (
            <T>Remove this plugin in the agent’s plugin manager.</T>
          ) : (
            <T>
              Remove this plugin in <Var>{target.displayName}</Var>’s plugin manager.
            </T>
          )}
        </MutedLine>
      ) : null}
      <ActionFeedback feedback={lock.feedback} />
    </>
  );
}

function StoreRemove({
  provider,
  plugin,
  refresh,
  compact,
}: {
  readonly provider: ServerProvider;
  readonly plugin: ServerProviderPlugin;
  readonly refresh: () => void;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const actions = useProviderPluginActions(
    provider,
    provider.displayName ?? gt`this agent`,
    plugin,
    undefined,
  );
  return (
    <>
      <Button
        variant="destructive-outline"
        {...(compact ? { size: "sm" as const } : {})}
        disabled={actions.locked}
        onClick={() => void actions.uninstall().then(refresh)}
      >
        {actions.busy
          ? gt`Removing…`
          : compact
            ? gt`Remove`
            : provider.displayName === undefined
              ? gt`Remove from this agent`
              : gt`Remove from ${{ agent: provider.displayName }}`}
      </Button>
      <ActionFeedback feedback={actions.feedback} />
    </>
  );
}
