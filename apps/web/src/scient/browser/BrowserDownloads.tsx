import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  BrowserDownload,
  BrowserDownloadsReply,
  BrowserDownloadsRequest,
} from "@t3tools/contracts/scient/browserDownloads";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { hasRightToLeftLetter, textDirection } from "@t3tools/shared/textDirection";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { ArrowDownToLine, Ellipsis, FolderOpen, Pause, Play, Search, X } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { revealInFileExplorerLabel } from "~/components/preview/fileExplorerLabel";
import { RelativeTime } from "~/components/RelativeTime";
import { Input } from "~/components/ui/input";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { formatBytes } from "~/lib/formatBytes";
import { openWithChoice, withOpenWithApps } from "~/scient/files/fileOpenWith";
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
  app?: BrowserDownloadsRequest["app"],
) => ReturnType<typeof requestBrowserDownloads>;

type Preview = ((path: string) => Promise<boolean>) | undefined;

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
  onPreview,
}: {
  environmentId: EnvironmentId;
  profileId: string;
  incognito: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPreview?: Preview;
}) {
  const gt = useGT();
  const key = browserDownloadsKey(environmentId, profileId);
  const downloads = useAtomValue(browserDownloadsAtom(key));
  const request: Request = (action, id, app) =>
    requestBrowserDownloads({
      environmentId,
      profileId,
      action,
      ...(app ? { app } : {}),
      ...(id === undefined ? {} : { id }),
    });
  const changeOpen = (next: boolean) => {
    void request("view");
    onOpenChange(next);
  };
  const preview =
    onPreview &&
    (async (path: string) => {
      if (!(await onPreview(path))) return false;
      changeOpen(false);
      return true;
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
        <Popover open={open} onOpenChange={changeOpen}>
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
            width="sm"
            padding="none"
            initialFocus={popup}
            finalFocus={arrow}
          >
            <DownloadList
              key={key}
              downloads={downloads}
              incognito={incognito}
              request={request}
              preview={preview}
            />
          </PopoverPopup>
        </Popover>
      ) : null}
    </>
  );
}

function DownloadList({
  downloads,
  incognito,
  request,
  preview,
}: {
  downloads: readonly BrowserDownload[];
  incognito: boolean;
  request: Request;
  preview: Preview;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [search, setSearch] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const query = search?.trim().normalize().toLowerCase();
  const visible = query
    ? downloads.filter(({ name }) => name.normalize().toLowerCase().includes(query))
    : downloads;
  const stopSearch = () => {
    setSearch(null);
    trigger.current?.focus();
  };
  const openFolder = async () => {
    if (!(await request("openFolder"))?.done) {
      toastManager.add({ type: "error", title: gt`Could not open ${{ name: gt`Downloads` }}` });
    }
  };
  return (
    <>
      <div className="flex items-center gap-0.5 py-1.5 ps-3 pe-1.5">
        <PopoverTitle size="compact" className={search === null ? "flex-1" : "sr-only"}>
          <T>Downloads</T>
        </PopoverTitle>
        {search !== null ? (
          <Input
            size="compact"
            className="me-1 min-w-0 flex-1"
            autoFocus
            aria-label={gt`Search files`}
            placeholder={gt`Search files…`}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                stopSearch();
              }
            }}
          />
        ) : null}
        {downloads.length > 0 || search !== null ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            ref={trigger}
            data-download-header={search !== null ? "" : undefined}
            aria-label={search === null ? gt`Search files` : gt`Clear search`}
            onClick={() => (search === null ? setSearch("") : stopSearch())}
          >
            {search === null ? <Search /> : <X />}
          </Button>
        ) : null}
        {search === null ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-download-header=""
                  aria-label={gt`More options`}
                />
              }
            >
              <Ellipsis />
            </MenuTrigger>
            <MenuPopup align="end" width="content">
              <MenuItem onClick={() => void openFolder()}>{gt`Open Downloads folder`}</MenuItem>
              <MenuItem
                disabled={downloads.every(isArriving)}
                onClick={() => void request("clear")}
              >
                <T>Clear finished</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      {incognito ? (
        <p className="px-3 pb-2 text-xs text-muted-foreground">
          <T>Incognito keeps this list until you quit Scient. The files stay.</T>
        </p>
      ) : null}
      {visible.length > 0 ? (
        <ul className="max-h-[min(50vh,22rem)] overflow-y-auto border-t border-border/60 p-1">
          {visible.map((download) => (
            <DownloadRow
              key={download.id}
              download={download}
              request={request}
              preview={preview}
            />
          ))}
        </ul>
      ) : (
        <p className="border-t border-border/60 px-6 py-8 text-center text-sm text-balance text-muted-foreground">
          {query ? (
            messages(msg("No matching files."))
          ) : (
            <T>Files you download go to your Downloads folder and are listed here.</T>
          )}
        </p>
      )}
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
  label,
  downloads,
  className,
}: {
  label?: string;
  downloads: ReadonlyArray<BrowserDownload>;
  className: string;
}) {
  const progress = arrived(downloads);
  if (progress === null) return null;
  return (
    <span
      role={label ? "progressbar" : undefined}
      aria-label={label}
      aria-valuenow={label ? Math.floor(progress * 100) : undefined}
      className={cn("block overflow-hidden rounded-full bg-primary/25", className)}
    >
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
  icon,
  onClick,
}: {
  label: string;
  /** Names the file too, for someone who reaches the button without seeing its row. */
  description?: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          aria-label={description}
          onClick={onClick}
        />
      }
      label={label}
    >
      {icon}
    </SharedTooltipTrigger>
  );
}

function DownloadRow({
  download,
  request,
  preview,
}: {
  download: BrowserDownload;
  request: Request;
  preview: Preview;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { id, name, state, file, canOpen, canResume } = download;
  const arriving = isArriving(download);
  const there = state === "saved" && file !== "missing";
  const opens = canOpen && file === "present";
  const reveal = revealInFileExplorerLabel(navigator.platform, messages);

  const previews = download.canPreview && file === "present" && preview !== undefined;
  const row = useRef<HTMLLIElement>(null);
  const focusAfterRemoval = useRef<HTMLElement | null>(null);
  const [offered, setOffered] = useState<BrowserDownloadsReply["offered"]>();
  const apps = withOpenWithApps([], offered ?? null, messages)[0];
  const show = async (
    action: "primary" | "open" | "reveal" | "preview" | "openWith" | "copyPath",
    app?: BrowserDownloadsRequest["app"],
  ): Promise<void> => {
    const command =
      action === "primary" ? (previews ? "preview" : opens ? "open" : "reveal") : action;
    const reply = await request(command, id, app);
    if (reply?.previewPath) {
      if (await preview?.(reply.previewPath)) return;
      // A WSL viewer may not be able to map this Windows folder. Only a normal click may
      // fall back to the host. "Open in Scient" must never launch a different app.
      if (action === "primary") return show(opens ? "open" : "reveal");
    } else if (reply?.done || reply?.downloads.find((entry) => entry.id === id)?.file === "missing")
      return;
    toastManager.add({
      type: "error",
      title: action === "copyPath" ? gt`Could not copy path` : gt`Could not open ${{ name }}`,
    });
  };

  const remove = () => {
    const current = row.current;
    const next = current?.nextElementSibling ?? current?.previousElementSibling;
    // Repeating Enter must never cancel a live transfer.
    const target = next?.querySelector<HTMLElement>("[data-download-menu]");
    focusAfterRemoval.current =
      target ??
      current?.closest('[role="dialog"]')?.querySelector<HTMLElement>("[data-download-header]") ??
      null;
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
        <Bar label={name} downloads={[download]} className="mt-0.5 h-1 w-full" />
      ) : null}
    </span>
  );

  return (
    <li ref={row} className="flex min-w-0 items-center gap-0.5 pe-0.5">
      {there ? (
        <Button
          variant="ghost"
          size="row"
          type="button"
          className="min-w-0 flex-1 shrink"
          aria-label={previews || opens ? gt`Open ${{ name }}` : gt`Show ${{ name }} in its folder`}
          onClick={() => void show("primary")}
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
      {state === "saving" ? null : arriving ? (
        <RowAction
          label={gt`Cancel download`}
          description={gt`Cancel ${{ name }}`}
          icon={<X />}
          onClick={() => void request("cancel", id)}
        />
      ) : (
        <Menu
          onOpenChange={(open) => {
            if (open && opens) void request("apps", id).then((reply) => setOffered(reply?.offered));
          }}
        >
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                data-download-menu=""
                aria-label={gt`More actions for ${{ name }}`}
              />
            }
          >
            <Ellipsis />
          </MenuTrigger>
          <MenuPopup
            align="end"
            width="content"
            finalFocus={() => focusAfterRemoval.current ?? true}
          >
            {previews ? (
              <MenuItem onClick={() => void show("preview")}>{gt`Open in Scient`}</MenuItem>
            ) : null}
            {opens ? (
              <MenuSub>
                <MenuSubTrigger>{gt`Open with`}</MenuSubTrigger>
                <MenuSubPopup width="content">
                  {!offered?.apps.some((app) => app.isDefault) ? (
                    <MenuItem onClick={() => void show("open")}>{gt`Default app`}</MenuItem>
                  ) : null}
                  {apps?.children?.map((item) => (
                    <MenuItem
                      key={item.id}
                      onClick={() => {
                        const app = openWithChoice(item.id, offered ?? null, new Set());
                        if (app) void show("openWith", app);
                      }}
                    >
                      {item.label}
                    </MenuItem>
                  ))}
                </MenuSubPopup>
              </MenuSub>
            ) : null}
            {there ? (
              <>
                <MenuItem onClick={() => void show("reveal")}>{reveal}</MenuItem>
                <MenuItem onClick={() => void show("copyPath")}>{gt`Copy path`}</MenuItem>
                <MenuSeparator />
              </>
            ) : null}
            <MenuItem onClick={remove}>{gt`Remove from list`}</MenuItem>
          </MenuPopup>
        </Menu>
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
  const messages = useMessages();
  const received = formatBytes(download.receivedBytes);
  const total = download.totalBytes === null ? null : formatBytes(download.totalBytes);
  const size = total === null ? received : gt`${{ received }} of ${{ total }}`;
  switch (download.state) {
    case "downloading": {
      const rate = download.bytesPerSecond;
      if (!rate) return size;
      const left = (download.totalBytes ?? 0) - download.receivedBytes;
      const remaining = left > 0 ? formatDuration(Math.ceil(left / rate) * 1000, messages) : null;
      return (
        <>
          {size}
          <span className="block tabular-nums">
            <bdi dir="ltr">{formatBytes(rate)}/s</bdi>
            {remaining ? <> · {gt`${{ remaining }} left`}</> : null}
          </span>
        </>
      );
    }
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
