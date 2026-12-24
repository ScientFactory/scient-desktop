import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";

import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import type { AccountService } from "./accountServices";
import { ServiceAgentsList, type useAccountService } from "./ServiceAgents";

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
 * Connect on the row of a service each agent reaches in its own way: a card with one line per
 * agent, so nothing opens or installs before the person picks the agent. Once an agent has the
 * service the same card opens from Manage. The row holds the state, so a sign-in finished in the
 * browser is noticed after the card closes.
 */
export function ConnectService({
  service,
  access,
}: {
  readonly service: AccountService;
  readonly access: ReturnType<typeof useAccountService>;
}) {
  const gt = useGT();
  const { routes, audience, canWrite } = access;
  // While every agent is still being read, Connect could turn into Manage under the pointer.
  // Antigravity alone can stay unread until the card asks its store what it needs.
  const reading =
    routes.every((route) => route.state === "checking") &&
    routes.some((route) => route.family !== "antigravity-store");
  if (!canWrite || reading) return null;
  if (routes.length === 0) return <ConnectOnPage service={service} />;
  const manage = audience.connected.length > 0 || routes.some((route) => route.state === "off");
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant={manage ? "ghost-muted" : "outline"}
            aria-label={
              manage ? gt`Manage ${{ name: service.name }}` : gt`Connect ${{ name: service.name }}`
            }
          />
        }
      >
        {manage ? gt`Manage` : gt({ context: "verb, connects a service" })`Connect`}
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="end"
        sideOffset={6}
        padding="comfortable"
        aria-label={service.name}
        className="w-96 max-w-[calc(100vw-2rem)]"
      >
        <div className="grid gap-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-medium text-foreground">
              {manage ? (
                <T>
                  <Var>{service.name}</Var> in your agents
                </T>
              ) : (
                <T>
                  Connect <Var>{service.name}</Var> for
                </T>
              )}
            </p>
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={gt`Details for ${{ name: service.name }}`}
              render={
                <Link
                  to="/settings/extensions/item/account/$serviceId"
                  params={{ serviceId: service.id }}
                />
              }
            >
              {gt`Details`}
            </Button>
          </div>
          <ServiceAgentsList service={service} access={access} showPluginLink />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
