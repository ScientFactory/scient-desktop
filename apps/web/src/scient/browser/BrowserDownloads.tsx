import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  BrowserDownload,
  BrowserDownloadsRequest,
} from "@t3tools/contracts/scient/browserDownloads";
import { hasRightToLeftLetter, textDirection } from "@t3tools/shared/textDirection";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { ArrowDownToLine, FolderOpen, Pause, Play, X } from "lucide-react";
import { type MouseEvent, type ReactNode, useRef, useState } from "react";

import { revealInFileExplorerLabel } from "~/components/preview/fileExplorerLabel";
import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "~/components/ui/button";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";

import {
  browserDownloadsAtom,
  browserDownloadsKey,
  isArriving,
  requestBrowserDownloads,
} from "./browserDownloadsState";

type Request = (
  action: BrowserDownloadsRequest["action"],
  id?: string,
) => ReturnType<typeof requestBrowserDownloads>;

const NOT_FINISHED: ReadonlySet<BrowserDownload["state"]> = new Set([
  "failed",
  "unsaved",
  "stopped",
]);

/** How much has arrived, from 0 to 1, of the files whose size the site gave; null without any. */
const arrived = (downloads: ReadonlyArray<BrowserDownload>): number | null => {
  let received = 0;
  let total = 0;
  for (const { receivedBytes, totalBytes } of downloads) {
    if (totalBytes === null) continue;
    received += receivedBytes;
    total += totalBytes;
  }
  return total > 0 ? Math.min(1, received / total) : null;
};

/**
 * The toolbar's downloads arrow and its list. The arrow is there once the profile has a download,
 * and while the list is open from the menu.
 */
export function BrowserDownloads({
  environmentId,
  profileId,
  incognito,
  open,
  onOpenChange,
}: {
  environmentId: EnvironmentId;
  profileId: string;
  incognito: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const key = browserDownloadsKey(environmentId, profileId);
  const downloads = useAtomValue(browserDownloadsAtom(key));
  const request: Request = (action, id) =>
    requestBrowserDownloads({
      environmentId,
      profileId,
      action,
      ...(id === undefined ? {} : { id }),
    });
  // Focus returns to the arrow when the list closes, so an arrow used once stays.
  const [used, setUsed] = useState(false);
  const arrow = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  if (open && !used) setUsed(true);

  const arriving = downloads.filter((entry) => isArriving(entry) && entry.state !== "interrupted");
  // Nothing in an open list is news, and closing it counts all of it as seen.
  const news = open ? [] : downloads.filter((entry) => !isArriving(entry) && !entry.seen);
  const problem =
    news.some((entry) => NOT_FINISHED.has(entry.state)) ||
    downloads.some((entry) => entry.state === "interrupted");
  const count = arriving.length;
  const label =
    count > 0
      ? gt`Downloads, ${plural({ count }, { one: part`${{ count }} in progress`, other: part`${{ count }} in progress` })}`
      : problem
        ? gt`Downloads, a file needs attention`
        : news.length > 0
          ? gt`Downloads, new file saved`
          : gt`Downloads`;

  return (
    <>
      <span className="sr-only" role="status" aria-live="polite">
        <Announcement key={key} downloads={downloads} />
      </span>
      {downloads.length > 0 || open || used ? (
        <Popover
          open={open}
          onOpenChange={(next) => {
            void request("view");
            onOpenChange(next);
          }}
        >
          <SharedTooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <Button
                    ref={arrow}
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    className="relative"
                    aria-label={label}
                  />
                }
              />
            }
            label={gt`Downloads`}
          >
            <ArrowDownToLine className={cn(count > 0 && "text-primary")} />
            <Bar downloads={arriving} className="absolute inset-x-1 bottom-0 h-0.5" />
            {count > 1 ? (
              <CornerMark tone="count">{count}</CornerMark>
            ) : count === 0 && problem ? (
              <CornerMark tone="problem">!</CornerMark>
            ) : count === 0 && news.length > 0 ? (
              <span className="absolute end-0.5 top-0.5 size-1.5 rounded-full bg-primary" />
            ) : null}
          </SharedTooltipTrigger>
          {/* On its first button, the button's tooltip would cover the newest file. */}
          <PopoverPopup
            ref={popup}
            align="end"
            width="lg"
            padding="none"
            initialFocus={popup}
            finalFocus={arrow}
          >
            <div className="flex items-center justify-between gap-2 py-1.5 ps-3 pe-1.5">
              <PopoverTitle size="compact">
                <T>Downloads</T>
              </PopoverTitle>
              <RowAction
                label={gt`Open Downloads folder`}
                icon={<FolderOpen />}
                onClick={() => void request("openFolder")}
              />
            </div>
            {downloads.length > 0 ? (
              <>
                <ul className="max-h-[min(50vh,22rem)] overflow-y-auto border-y border-border/60 p-1">
                  {downloads.map((download) => (
                    <DownloadRow key={download.id} download={download} request={request} />
                  ))}
                </ul>
                <div className="flex justify-end p-1.5">
                  <Button
                    variant="ghost"
                    size="compact"
                    disabled={downloads.every(isArriving)}
                    onClick={() => void request("clear")}
                  >
                    <T>Clear finished</T>
                  </Button>
                </div>
              </>
            ) : (
              <p className="border-t border-border/60 px-6 py-8 text-center text-sm text-balance text-muted-foreground">
                <T>Files you download go to your Downloads folder and are listed here.</T>
              </p>
            )}
            {incognito ? (
              <p className="border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
                <T>Incognito keeps this list until you quit Scient. The files stay.</T>
              </p>
            ) : null}
          </PopoverPopup>
        </Popover>
      ) : null}
    </>
  );
}

function CornerMark({ tone, children }: { tone: "count" | "problem"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "absolute -end-0.5 -top-0.5 grid h-3 min-w-3 place-items-center rounded-full px-0.5 text-3xs leading-none font-semibold tabular-nums",
        tone === "count" ? "bg-primary text-primary-foreground" : "bg-destructive text-white",
      )}
    >
      {children}
    </span>
  );
}

/** Drawn again only when the numbers change, unlike an animated bar. */
function Bar({
  downloads,
  className,
}: {
  downloads: ReadonlyArray<BrowserDownload>;
  className: string;
}) {
  const progress = arrived(downloads);
  if (progress === null) return null;
  return (
    <span className={cn("block overflow-hidden rounded-full bg-primary/25", className)}>
      <span
        className="block h-full rounded-full bg-primary"
        style={{ width: `${progress * 100}%` }}
      />
    </span>
  );
}

function RowAction({
  label,
  description = label,
  removesEntry,
  icon,
  onClick,
}: {
  label: string;
  /** Names the file too, for someone who reaches the button without seeing its row. */
  description?: string;
  removesEntry?: boolean;
  icon: ReactNode;
  onClick: (event: MouseEvent<HTMLElement>) => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          aria-label={description}
          data-download-remove={removesEntry || undefined}
          onClick={onClick}
        />
      }
      label={label}
    >
      {icon}
    </SharedTooltipTrigger>
  );
}

function DownloadRow({ download, request }: { download: BrowserDownload; request: Request }) {
  const gt = useGT();
  const messages = useMessages();
  const { id, name, state, file, canOpen, canResume } = download;
  const arriving = isArriving(download);
  const there = state === "saved" && file !== "missing";
  const opens = canOpen && file === "present";
  const reveal = revealInFileExplorerLabel(navigator.platform, messages);

  const show = async (action: "open" | "reveal") => {
    const reply = await request(action, id);
    // A file that is gone says so in its row.
    const now = reply?.downloads.find((entry) => entry.id === id);
    if (reply?.done || now?.file === "missing") return;
    toastManager.add({ type: "error", title: gt`Could not open ${{ name }}` });
  };

  const remove = (event: MouseEvent<HTMLElement>) => {
    const row = event.currentTarget.closest("li");
    const next = row?.nextElementSibling ?? row?.previousElementSibling;
    // Repeating Enter may remove another result, but must never cancel a live transfer.
    const target = next?.querySelector<HTMLElement>("[data-download-remove]");
    (target ?? row?.closest<HTMLElement>('[role="dialog"]'))?.focus();
    void request("remove", id);
  };

  const details = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
      <FileName name={name} gone={state === "saved" && !there} />
      <span
        className={cn(
          "text-xs font-normal text-muted-foreground",
          NOT_FINISHED.has(state) && "text-destructive-foreground",
        )}
      >
        <DownloadStatus download={download} />
      </span>
      {arriving && state !== "saving" ? (
        <Bar downloads={[download]} className="mt-0.5 h-1 w-full" />
      ) : null}
    </span>
  );

  return (
    <li className="flex min-w-0 items-center gap-0.5 pe-0.5">
      {there ? (
        <Button
          variant="ghost"
          size="row"
          type="button"
          className="min-w-0 flex-1 shrink"
          aria-label={opens ? gt`Open ${{ name }}` : gt`Show ${{ name }} in its folder`}
          onClick={() => void show(opens ? "open" : "reveal")}
        >
          {details}
        </Button>
      ) : (
        <div className="flex min-h-8 min-w-0 flex-1 border border-transparent px-2 py-1 text-sm">
          {details}
        </div>
      )}
      {state === "downloading" ? (
        <RowAction
          label={gt({ context: "pause a download" })`Pause`}
          description={gt`Pause ${{ name }}`}
          icon={<Pause />}
          onClick={() => void request("pause", id)}
        />
      ) : canResume ? (
        <RowAction
          label={gt({ context: "resume a download" })`Resume`}
          description={gt`Resume ${{ name }}`}
          icon={<Play />}
          onClick={() => void request("resume", id)}
        />
      ) : null}
      {there ? (
        <RowAction
          label={reveal}
          description={gt`Show ${{ name }} in its folder`}
          icon={<FolderOpen />}
          onClick={() => void show("reveal")}
        />
      ) : null}
      {state === "saving" ? null : (
        <RowAction
          label={arriving ? gt`Cancel download` : gt`Remove from list`}
          removesEntry={!arriving}
          description={arriving ? gt`Cancel ${{ name }}` : gt`Remove ${{ name }} from the list`}
          icon={<X />}
          onClick={arriving ? () => void request("cancel", id) : remove}
        />
      )}
    </li>
  );
}

/** Keeps the extension in view however long the name, in the direction the name reads. */
function FileName({ name, gone }: { name: string; gone: boolean }) {
  const dot = name.lastIndexOf(".");
  const end = dot > 0 ? dot : name.length;
  return (
    <span className={cn("flex min-w-0 font-medium", gone && "text-muted-foreground")}>
      {hasRightToLeftLetter(name) ? (
        <span dir={textDirection(name)} className="inline-flex min-w-0">
          <bdi className="truncate">{name.slice(0, end)}</bdi>
          <bdi className="shrink-0">{name.slice(end)}</bdi>
        </span>
      ) : (
        <MiddleTruncate value={name} />
      )}
    </span>
  );
}

function DownloadStatus({ download }: { download: BrowserDownload }) {
  const gt = useGT();
  const received = formatBytes(download.receivedBytes);
  const total = download.totalBytes === null ? null : formatBytes(download.totalBytes);
  const size = total === null ? received : gt`${{ received }} of ${{ total }}`;
  switch (download.state) {
    case "downloading":
      return size;
    case "paused":
      return gt`Paused · ${{ size }}`;
    case "interrupted":
      return gt`Interrupted · ${{ size }}`;
    case "saving":
      return gt`Saving…`;
    case "cancelled":
      return gt({ context: "a download" })`Cancelled`;
    case "failed":
      return gt`The download failed. Start it again from the site.`;
    case "stopped":
      return gt`Stopped before it finished. Start it again from the site.`;
    case "unsaved":
      return download.problem === "space"
        ? gt`Not saved: this disk is full.`
        : download.problem === "access"
          ? gt`Not saved: Scient may not write to your Downloads folder.`
          : gt`Not saved: something went wrong.`;
    case "saved":
      if (download.file === "missing") return gt`Moved or deleted`;
      if (download.file === "changed") return gt`Changed since it was downloaded`;
      return (
        <>
          <bdi>{received}</bdi> ·{" "}
          <RelativeTime timestamp={new Date(download.endedAt ?? 0).toISOString()} />
        </>
      );
  }
}

/** Says each new result once. What was already there, and progress, stay silent. */
function Announcement({ downloads }: { downloads: ReadonlyArray<BrowserDownload> }) {
  const gt = useGT();
  const [before, setBefore] = useState(downloads);
  const [said, setSaid] = useState("");
  if (before !== downloads) {
    setBefore(downloads);
    const ended = downloads.find(
      (entry) =>
        !isArriving(entry) &&
        before.some((earlier) => earlier.id === entry.id && isArriving(earlier)),
    );
    const name = ended?.name;
    if (name !== undefined && ended?.state !== "cancelled")
      setSaid(ended?.state === "saved" ? gt`${{ name }} is saved` : gt`${{ name }} did not finish`);
  }
  return said;
}
