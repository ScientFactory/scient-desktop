import { T } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { parseUrl } from "@t3tools/shared/url";
import { ChevronDown, Globe, History, RadioTower } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { BrowserHistoryEntry } from "~/browserHistoryStore";
// SCIENT-FORK:START — Scient Browser: everything beyond these few.
import { Button } from "~/components/ui/button";
// SCIENT-FORK:END
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from "~/components/ui/empty";
import { DiscoveryList } from "../ui/discovery-list";

import { PreviewLocalServerCard } from "./PreviewLocalServerCard";
import { PreviewRecentUrlCard } from "./PreviewRecentUrlCard";
import {
  groupPreviewServers,
  localServerKey,
  localUrlKey,
  useDiscoveredLocalServers,
} from "./useDiscoveredLocalServers";

interface Props {
  threadRef: ScopedThreadRef;
  environmentId: EnvironmentId;
  threadId: string;
  environmentHttpBaseUrl?: string | null | undefined;
  configuredUrls?: ReadonlyArray<string> | undefined;
  recentEntries: ReadonlyArray<BrowserHistoryEntry>;
  onRemoveRecent: (url: string) => void;
  onOpenUrl: (url: string) => void;
  // SCIENT-FORK:START — Scient: the browser's home page sits above these suggestions.
  home?: ReactNode;
  onShowHistory?: () => void;
  // SCIENT-FORK:END
  openDisabled: boolean;
}

export function PreviewEmptyState({
  threadRef,
  environmentId,
  threadId,
  environmentHttpBaseUrl,
  configuredUrls,
  recentEntries,
  onRemoveRecent,
  onOpenUrl,
  home,
  onShowHistory,
  openDisabled,
}: Props) {
  const [showOtherServers, setShowOtherServers] = useState(false);
  const servers = useDiscoveredLocalServers({
    environmentId,
    configuredUrls,
  });
  // SCIENT-FORK:START — a recent that one of this thread's servers already lists is left out.
  const groups = groupPreviewServers({ servers, threadId, environmentHttpBaseUrl });
  const relevantServerKeys = new Set(groups.relevant.map(localServerKey));
  const listedByServer = (url: string) => {
    const key = localUrlKey(url);
    return key !== null && relevantServerKeys.has(key);
  };
  // SCIENT-FORK:END
  const recents: BrowserHistoryEntry[] = [];
  for (const entry of recentEntries) {
    // SCIENT-FORK: recents a server lists are skipped.
    if (parseUrl(entry.url) !== null && !listedByServer(entry.url)) recents.push(entry);
    if (recents.length === 8) break;
  }
  // SCIENT-FORK:START — other servers a recent already opens are left out.
  const recentLocalKeys = new Set(
    recents.map((entry) => localUrlKey(entry.url)).filter((key): key is string => key !== null),
  );
  const otherServers = groups.other.filter(
    (server) => !recentLocalKeys.has(localServerKey(server)),
  );
  // SCIENT-FORK:END

  if (!home && groups.relevant.length === 0 && recents.length === 0 && otherServers.length === 0) {
    return (
      <Empty>
        <EmptyMedia variant="icon">
          <Globe className="size-4.5 text-muted-foreground" />
        </EmptyMedia>
        <EmptyTitle>
          <T>No preview yet</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>
            Type a URL above, or run a project action with a Preview URL. Configured local previews
            appear here when ready.
          </T>
        </EmptyDescription>
      </Empty>
    );
  }

  return (
    <div className="scrollbar-gutter-both flex h-full min-h-0 overflow-y-auto px-5 py-8">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        {home}
        {groups.relevant.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <RadioTower className="size-4 shrink-0" />
              <h2 className="font-medium">
                <T>Local previews</T>
              </h2>
            </div>
            <div className="flex flex-col divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70 bg-background">
              {groups.relevant.map((server) => (
                <PreviewLocalServerCard
                  disabled={openDisabled}
                  key={`${server.host}:${server.port}`}
                  threadRef={threadRef}
                  server={server}
                  onOpen={() => onOpenUrl(server.requestedUrl)}
                />
              ))}
            </div>
          </div>
        ) : null}
        {recents.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <History className="size-4 shrink-0" />
              <h2 className="font-medium">
                <T>Recently used</T>
              </h2>
              {/* SCIENT-FORK:START — Scient Browser: everything beyond these few. */}
              {onShowHistory ? (
                <Button className="ms-auto" size="xs" variant="ghost" onClick={onShowHistory}>
                  <T>See all</T>
                </Button>
              ) : null}
              {/* SCIENT-FORK:END */}
            </div>
            <DiscoveryList>
              {recents.map((entry) => (
                <PreviewRecentUrlCard
                  key={entry.url}
                  threadRef={threadRef}
                  entry={entry}
                  disabled={openDisabled}
                  onOpen={() => onOpenUrl(entry.url)}
                  onRemove={() => onRemoveRecent(entry.url)}
                />
              ))}
            </DiscoveryList>
          </div>
        ) : null}
        {otherServers.length > 0 ? (
          <div className="flex flex-col gap-3">
            <button
              type="button"
              aria-expanded={showOtherServers}
              onClick={() => setShowOtherServers((current) => !current)}
              className="flex w-fit items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <RadioTower className="size-4 shrink-0" />
              <span>
                <T>Find another local server</T>
              </span>
              <span className="text-xs tabular-nums">{otherServers.length}</span>
              <ChevronDown
                className={`size-3.5 transition-transform ${showOtherServers ? "rotate-180" : ""}`}
              />
            </button>
            {showOtherServers ? (
              <>
                <div className="flex flex-col divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70 bg-background">
                  {otherServers.map((server) => (
                    <PreviewLocalServerCard
                      disabled={openDisabled}
                      key={`${server.host}:${server.port}`}
                      threadRef={threadRef}
                      server={server}
                      onOpen={() => onOpenUrl(server.requestedUrl)}
                    />
                  ))}
                </div>
                <p className="px-1 text-xs text-muted-foreground">
                  <T>Other browser-ready servers detected in this environment.</T>
                </p>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
