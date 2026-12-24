import type { ProviderStoreEntry } from "@t3tools/contracts/scient/extensions";
import type { ServerProvider } from "@t3tools/contracts/server";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { type ReactNode, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import type { AccountService } from "./accountServices";
import { ExtensionLink, type ExtensionTarget } from "./ExtensionRow";
import { useExtensionsEnvironment } from "./ExtensionsPage";
import { ServiceAgentsList, StoreEntryAgentsCard, type useAccountService } from "./ServiceAgents";

/** Connect on a service's row, when connecting starts on the service's own page. */
export function ConnectOnPage({ service }: { readonly service: AccountService }) {
  const gt = useGT();
  return (
    <Button
      size="sm"
      variant="outline"
      aria-label={gt`Connect ${{ name: service.name }}`}
      render={
        <Link
          to="/settings/extensions/item/account/$serviceId"
          params={{ serviceId: service.id }}
        />
      }
    >
      {gt({ context: "verb, connects a service" })`Connect`}
    </Button>
  );
}

/**
 * Connect on a row and the card it opens: one line per agent, so nothing opens or installs before
 * the person picks the agent.
 */
function ConnectCard({
  name,
  has,
  target,
  children,
}: {
  readonly name: string;
  /** An agent already has it. */
  readonly has: boolean;
  readonly target: ExtensionTarget;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const popupRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Agents can join the card after it opens, so it opens toward the larger half of the window.
  const [side, setSide] = useState<"top" | "bottom">("bottom");
  return (
    <Popover
      onOpenChange={(open) => {
        const row = triggerRef.current?.getBoundingClientRect();
        if (open && row) setSide(row.bottom > window.innerHeight / 2 ? "top" : "bottom");
      }}
    >
      <PopoverTrigger
        ref={triggerRef}
        render={<Button size="sm" variant="outline" aria-label={gt`Connect ${{ name }}`} />}
      >
        {gt({ context: "verb, connects a service" })`Connect`}
      </PopoverTrigger>
      <PopoverPopup
        ref={popupRef}
        // The card itself, so opening it doesn't ring its first link.
        initialFocus={popupRef}
        side={side}
        align="end"
        sideOffset={6}
        padding="comfortable"
        aria-label={name}
        className="w-104 max-w-[calc(100vw-2rem)]"
      >
        <div className="grid gap-3">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-sm font-medium text-foreground">
              {has ? (
                <T>
                  <Var>{name}</Var> in your agents
                </T>
              ) : (
                <T>
                  Connect <Var>{name}</Var> for
                </T>
              )}
            </p>
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={gt`Details for ${{ name }}`}
              render={<ExtensionLink target={target} />}
            >
              {gt`Details`}
            </Button>
          </div>
          {children}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * Connect for a service each agent reaches in its own way. The row holds the state, so a sign-in
 * finished in the browser is noticed after the card closes.
 */
export function ConnectService({
  service,
  access,
}: {
  readonly service: AccountService;
  readonly access: ReturnType<typeof useAccountService>;
}) {
  const { routes, audience, canWrite } = access;
  if (!canWrite) return null;
  if (service.id === "telegram" || routes.length === 0) return <ConnectOnPage service={service} />;
  return (
    <ConnectCard
      name={service.name}
      has={audience.connected.length > 0 || routes.some((route) => route.state === "off")}
      target={{ kind: "account", serviceId: service.id }}
    >
      <ServiceAgentsList service={service} access={access} showPluginLink />
    </ConnectCard>
  );
}

/** Connect for a plugin in an agent's store. */
export function ConnectStoreEntry({
  provider,
  entry,
  installed,
}: {
  readonly provider: ServerProvider;
  readonly entry: ProviderStoreEntry;
  readonly installed: boolean;
}) {
  const { canWrite } = useExtensionsEnvironment();
  if (!canWrite) return null;
  return (
    <ConnectCard
      name={entry.displayName}
      has={installed}
      target={{ kind: "provider-store", instanceId: provider.instanceId, entryId: entry.id }}
    >
      <StoreEntryAgentsCard entry={entry} provider={provider} />
    </ConnectCard>
  );
}
