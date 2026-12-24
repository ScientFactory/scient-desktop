import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT } from "gt-react";
import { WebhookIcon } from "lucide-react";
import { useState } from "react";

import type { ComposerBannerStackItem } from "../../components/chat/ComposerBannerStack";
import { useEnvironmentQuery } from "../../state/query";
import { extensionsInventory } from "./extensionsState";
import { providerLabel } from "./extensionsView";
import { hookPluginsLostOnSwitch } from "./pluginHookReach";

/**
 * One notice when a thread moves to an agent that will not run hooks the previous agent ran.
 * Reads Scient's plugin inventory only while the two agents differ.
 */
export function useHookSwitchBannerItem(input: {
  readonly environmentId: EnvironmentId;
  readonly previous: ServerProvider | undefined;
  readonly next: ServerProvider | undefined;
}): ComposerBannerStackItem | null {
  const gt = useGT();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const switching =
    input.previous !== undefined &&
    input.next !== undefined &&
    input.previous.instanceId !== input.next.instanceId;
  const inventory = useEnvironmentQuery(
    switching ? extensionsInventory({ environmentId: input.environmentId, input: {} }) : null,
  );
  if (!switching) return null;
  const lost = hookPluginsLostOnSwitch(input.previous, input.next, inventory.data?.plugins ?? []);
  if (lost.length === 0) return null;
  const key = `${input.previous!.instanceId}>${input.next!.instanceId}:${lost
    .map((plugin) => plugin.key)
    .join(",")}`;
  if (dismissed === key) return null;
  const agent = providerLabel(input.next!);
  const plugins = lost.map((plugin) => plugin.name).join(", ");
  return {
    id: "plugin-hooks-switch",
    variant: "info",
    icon: <WebhookIcon />,
    // Several plugins or a long name wrap: the title says it all, so nothing may be cut from it.
    title: (
      <span className="whitespace-normal wrap-anywhere">
        {gt`Hooks from ${{ plugins }} may not run in ${{ agent }}`}
      </span>
    ),
    dismissLabel: gt`Dismiss`,
    onDismiss: () => setDismissed(key),
  };
}
