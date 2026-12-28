import type {
  ConnectorProviderSupport,
  ExtensionAudience,
} from "@t3tools/contracts/scient/extensions";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { ScrollArea } from "../../components/ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { useExtensionsEnvironment, GHOST_LINK_CLASS } from "./ExtensionsPage";
import {
  audienceLabel,
  audienceNames,
  audienceSupport,
  canLoadClaudePlugins,
  listLabels,
  providerAvailable,
  worksWithCardAgents,
} from "./extensionsView";

/** An agent's logo with its name below; an amber dot marks one that works with limits. */
function AgentTileContent({
  entry,
  iconUrl,
}: {
  readonly entry: ConnectorProviderSupport;
  readonly iconUrl: string | undefined;
}) {
  return (
    <>
      <ProviderInstanceIcon
        driverKind={entry.driver}
        displayName={entry.displayName}
        acpRegistryIconUrl={iconUrl}
        iconClassName="size-7"
        indicatorBackground="var(--popover)"
        {...(entry.status !== "supported" ? { statusDotClassName: "bg-warning" } : {})}
      />
      <span className="line-clamp-2 w-full text-xs leading-tight text-muted-foreground">
        {entry.displayName}
      </span>
    </>
  );
}

const AGENT_TILE_CLASS = "flex w-[4.5rem] flex-col items-center gap-1.5 py-1 text-center";

/** How long the pointer rests on "Works with" before its card opens. */
const WORKS_WITH_OPEN_DELAY_MS = 200;

/**
 * A press pins the reason even if hover/focus just opened it; otherwise a tap following focus would
 * immediately close the explanation. Keep the tooltip inside the card's open scope.
 */
function LimitedAgentTile({
  entry,
  iconUrl,
}: {
  readonly entry: ConnectorProviderSupport;
  readonly iconUrl: string | undefined;
}) {
  const gt = useGT();
  const [shown, setShown] = useState<"closed" | "shown" | "pinned">("closed");
  const reason = entry.reason ?? gt`Works with limits`;
  return (
    <Tooltip
      open={shown !== "closed"}
      onOpenChange={(next, details) => {
        // Presses are handled below; everything else shows or hides it.
        if (details.reason === "trigger-press") return;
        if (!next) setShown("closed");
        else setShown((current) => (current === "pinned" ? "pinned" : "shown"));
      }}
    >
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={gt`${{ agent: entry.displayName }}: ${{ reason }}`}
            onClick={() => setShown((current) => (current === "pinned" ? "closed" : "pinned"))}
            className={cn(
              AGENT_TILE_CLASS,
              "cursor-default rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            )}
          />
        }
      >
        <AgentTileContent entry={entry} iconUrl={iconUrl} />
      </TooltipTrigger>
      <TooltipPopup side="top">{reason}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * Move keyboard focus into the card so Tab can reach limited agents' reasons; omit unusable agents
 * because the count already communicates their absence.
 */
const SCIENT_AUDIENCE = { layer: "scient" } as const;

export function WorksWithValue({
  audience = SCIENT_AUDIENCE,
}: {
  readonly audience?: ExtensionAudience | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { inventory, providers } = useExtensionsEnvironment();
  const candidates =
    audience.layer === "shared"
      ? providers.filter((agent) => providerAvailable(agent) && canLoadClaudePlugins(agent))
      : providers;
  const support = audienceSupport(audience, candidates, inventory?.providerSupport ?? [], messages);
  const usable = worksWithCardAgents(audience, support);
  if (support.length === 0 || (audience.layer === "shared" && !usable.length)) {
    return (
      <span className="text-muted-foreground">
        <T>No agents reported</T>
      </span>
    );
  }
  const count =
    audience.layer === "shared" ||
    (audience.layer === "scient" && audience.agents !== undefined && usable.length > 0)
      ? listLabels(
          usable.map((entry) => entry.displayName),
          messages,
        )
      : audienceNames(audience, messages);
  if (usable.length === 0) return <span>{count}</span>;
  const iconUrlOf = (entry: ConnectorProviderSupport) =>
    providers.find((provider) => provider.instanceId === entry.providerInstanceId)?.iconUrl;
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={WORKS_WITH_OPEN_DELAY_MS}
        closeDelay={120}
        render={
          <button
            type="button"
            aria-label={gt`Works with: ${{ names: count }}`}
            className={cn(GHOST_LINK_CLASS, "text-foreground")}
          />
        }
      >
        {count}
      </PopoverTrigger>
      {/* Above the count, left edges aligned; below only when there is no room
          above, and shifted sideways only as far as the viewport needs. */}
      <PopoverPopup
        side="top"
        align="start"
        sideOffset={8}
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }}
        padding="comfortable"
        aria-label={gt`Agents`}
        initialFocus={(openType) => openType === "keyboard"}
        className="w-max"
      >
        {/* The width limit sits on the content, independent of the positioner's
            measurements, so the card is measured, and placed, at that width.
            A wide 4rem fade marks whichever edge still has more agents, so the
            row reads as scrollable. */}
        <ScrollArea
          scrollFade
          hideScrollbars
          className="h-auto max-w-[min(396px,calc(100vw-3rem))] [&>[data-slot=scroll-area-viewport]]:[--fade-size:4rem]"
        >
          <ul className="flex w-max gap-1">
            {usable.map((entry) => (
              <li
                key={entry.providerInstanceId}
                data-support={entry.status}
                className={entry.status !== "supported" ? undefined : AGENT_TILE_CLASS}
              >
                {entry.status !== "supported" ? (
                  <LimitedAgentTile entry={entry} iconUrl={iconUrlOf(entry)} />
                ) : (
                  <AgentTileContent entry={entry} iconUrl={iconUrlOf(entry)} />
                )}
              </li>
            ))}
          </ul>
        </ScrollArea>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * The agents an item works with, as their logos, for a table cell. Every agent reads "All
 * agents"; an agent one step away from it shows dimmed, its step in the tooltip.
 */
export function WorksWithAgents({
  audience = SCIENT_AUDIENCE,
}: {
  readonly audience?: ExtensionAudience | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { inventory, providers } = useExtensionsEnvironment();
  const support = audienceSupport(audience, providers, inventory?.providerSupport ?? [], messages);
  const usable = worksWithCardAgents(audience, support);
  // Scient's own connectors and plugins reach every agent: say so, not eleven logos.
  // "All agents" only when every agent has it now; one still to connect keeps its logo and reason.
  if (
    (audience.layer === "scient" && audience.agents === undefined) ||
    (support.length > 1 &&
      usable.length === support.length &&
      usable.every((entry) => entry.status === "supported"))
  )
    return (
      <span className="text-sm text-muted-foreground">
        <T>All agents</T>
      </span>
    );
  if (usable.length === 0)
    return (
      <span className="text-sm text-muted-foreground">{audienceNames(audience, messages)}</span>
    );
  const shown = usable.slice(0, 3);
  const more = usable.length - shown.length;
  const iconUrlOf = (entry: ConnectorProviderSupport) =>
    providers.find((provider) => provider.instanceId === entry.providerInstanceId)?.iconUrl;
  return (
    <ul className="flex items-center gap-2.5" aria-label={audienceLabel(audience, messages)}>
      {shown.map((entry) => (
        <li key={entry.providerInstanceId}>
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  // Focusable, so the keyboard reaches an agent's name and why it is waiting.
                  tabIndex={0}
                  role="img"
                  className={cn(
                    "flex rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    entry.status !== "supported" && "opacity-40",
                  )}
                  aria-label={
                    entry.status === "supported"
                      ? entry.displayName
                      : gt`${{ agent: entry.displayName }}: ${{ reason: entry.reason ?? gt`Works with limits` }}`
                  }
                />
              }
            >
              <ProviderInstanceIcon
                driverKind={entry.driver}
                displayName={entry.displayName}
                acpRegistryIconUrl={iconUrlOf(entry)}
                iconClassName="size-5"
              />
            </TooltipTrigger>
            <TooltipPopup side="top">
              {entry.status === "supported"
                ? entry.displayName
                : gt`${{ agent: entry.displayName }}: ${{ reason: entry.reason ?? gt`Works with limits` }}`}
            </TooltipPopup>
          </Tooltip>
        </li>
      ))}
      {more > 0 ? <li className="text-xs text-muted-foreground">+{more}</li> : null}
    </ul>
  );
}
