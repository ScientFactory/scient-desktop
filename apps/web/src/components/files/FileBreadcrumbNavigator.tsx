import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  RotateCw,
} from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useTheme } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";

import {
  FILE_BREADCRUMB_PICKER_PAGE_SIZE,
  fileBreadcrumbBackTarget,
  fileBreadcrumbDirectoryLabel,
  getFileBreadcrumbEntryIndex,
  resolveFileBreadcrumbPickerListing,
} from "./fileBreadcrumbPicker";
import { fileBreadcrumbs, type FileBreadcrumb } from "./filePath";
import { useProjectEntriesQuery } from "./projectFilesQueryState";

interface FileBreadcrumbNavigatorProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly projectName: string;
  readonly relativePath: string;
  readonly onOpenFile: (relativePath: string) => void;
  readonly currentFileControl?: ReactNode;
}

function crumbBrowseLabel(
  crumb: FileBreadcrumb,
  projectName: string,
  gt: ReturnType<typeof useGT>,
): string {
  return gt`Browse ${{ name: crumb.kind === "project" ? projectName : crumb.path }}`;
}

function PickerStatus(props: {
  readonly kind: "loading" | "error" | "message";
  readonly message: string;
  readonly onRetry?: () => void;
}) {
  return (
    <>
      <div
        className="flex min-h-8 items-center gap-2 px-2 py-1 text-muted-foreground scient-reading-ui text-xs"
        role="status"
      >
        {props.kind === "loading" ? (
          <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin" />
        ) : null}
        <span>{props.message}</span>
      </div>
      {props.kind === "error" && props.onRetry ? (
        <MenuItem closeOnClick={false} onClick={props.onRetry}>
          <RotateCw />
          <T>Try again</T>
        </MenuItem>
      ) : null}
    </>
  );
}

function FileBreadcrumbPickerMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly projectName: string;
  readonly initialDirectoryPath: string;
  readonly selectedFilePath: string;
  readonly onOpenFile: (relativePath: string) => void;
  readonly onRequestClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [directoryPath, setDirectoryPath] = useState(props.initialDirectoryPath);
  const [visibleEntryLimit, setVisibleEntryLimit] = useState(FILE_BREADCRUMB_PICKER_PAGE_SIZE);
  const entriesQuery = useProjectEntriesQuery(props.environmentId, props.cwd);
  const index =
    entriesQuery.data === null ? null : getFileBreadcrumbEntryIndex(entriesQuery.data.entries);
  const listing = resolveFileBreadcrumbPickerListing(
    {
      index,
      directoryPath,
      error: entriesQuery.error,
      isPending: entriesQuery.isPending,
      truncated: entriesQuery.data?.truncated ?? false,
    },
    messages,
  );
  const backTarget = fileBreadcrumbBackTarget(props.initialDirectoryPath, directoryPath);
  const directoryLabel = fileBreadcrumbDirectoryLabel(directoryPath, props.projectName);
  const visibleEntries =
    listing.state === "ready" ? listing.entries.slice(0, visibleEntryLimit) : [];
  const hiddenEntryCount =
    listing.state === "ready" ? Math.max(0, listing.entries.length - visibleEntries.length) : 0;
  const { resolvedTheme } = useTheme();

  const browseDirectory = (path: string) => {
    setDirectoryPath(path);
    setVisibleEntryLimit(FILE_BREADCRUMB_PICKER_PAGE_SIZE);
  };

  return (
    <MenuPopup
      align="start"
      aria-label={gt`${{ folder: directoryLabel }} contents`}
      className="w-72 max-w-[calc(100vw-1rem)]"
      side="bottom"
      sideOffset={6}
    >
      <MenuGroup>
        <MenuGroupLabel className="flex min-w-0 items-center">
          <Tooltip>
            <TooltipTrigger render={<span className="min-w-0 truncate" />}>
              {directoryLabel}
            </TooltipTrigger>
            <TooltipPopup side="top">{directoryPath || props.cwd}</TooltipPopup>
          </Tooltip>
        </MenuGroupLabel>
        {backTarget !== null ? (
          <>
            <MenuItem closeOnClick={false} onClick={() => browseDirectory(backTarget)}>
              <ChevronLeft />
              <T context="go to the parent folder">Back</T>
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        {listing.state === "loading" ? (
          <PickerStatus kind="loading" message={gt`Loading workspace files…`} />
        ) : listing.state === "error" ? (
          <PickerStatus kind="error" message={listing.message} onRetry={entriesQuery.refresh} />
        ) : (
          <>
            {visibleEntries.map((entry) => {
              const currentFile = entry.kind === "file" && entry.path === props.selectedFilePath;
              return (
                <MenuItem
                  key={entry.path}
                  closeOnClick={entry.kind === "file"}
                  data-current-file={currentFile}
                  variant={currentFile ? "selected" : "default"}
                  onClick={() => {
                    if (entry.kind === "directory") {
                      browseDirectory(entry.path);
                      return;
                    }
                    props.onRequestClose();
                    props.onOpenFile(entry.path);
                  }}
                >
                  <PierreEntryIcon pathValue={entry.path} kind={entry.kind} theme={resolvedTheme} />
                  <Tooltip>
                    <TooltipTrigger render={<span className="min-w-0 flex-1 truncate" />}>
                      {entry.label}
                    </TooltipTrigger>
                    <TooltipPopup side="top">{entry.path}</TooltipPopup>
                  </Tooltip>
                  {entry.kind === "directory" ? (
                    <ChevronRight aria-hidden className="ms-auto" />
                  ) : currentFile ? (
                    <Check aria-label={gt`Current file`} className="ms-auto" />
                  ) : null}
                </MenuItem>
              );
            })}
            {hiddenEntryCount > 0 ? (
              <MenuItem
                closeOnClick={false}
                onClick={() =>
                  setVisibleEntryLimit((limit) => limit + FILE_BREADCRUMB_PICKER_PAGE_SIZE)
                }
              >
                <ChevronDown />
                {gt`Show ${{ count: Math.min(hiddenEntryCount, FILE_BREADCRUMB_PICKER_PAGE_SIZE) }} more`}
              </MenuItem>
            ) : null}
            {listing.message ? <PickerStatus kind="message" message={listing.message} /> : null}
          </>
        )}
      </MenuGroup>
    </MenuPopup>
  );
}

export function FileBreadcrumbNavigator({
  environmentId,
  cwd,
  projectName,
  relativePath,
  onOpenFile,
  currentFileControl,
}: FileBreadcrumbNavigatorProps) {
  const gt = useGT();
  const [openCrumbPath, setOpenCrumbPath] = useState<string | null>(null);
  const breadcrumbs = fileBreadcrumbs(projectName, relativePath);

  const [previousPath, setPreviousPath] = useState(relativePath);
  if (previousPath !== relativePath) {
    setPreviousPath(relativePath);
    setOpenCrumbPath(null);
  }

  return (
    // ps-1 keeps the first crumb's hover inside the scrolling strip, which clips at its edge.
    <div className="flex h-full w-max min-w-full items-center ps-1 scient-reading-ui text-xs">
      {breadcrumbs.map((crumb, index) => {
        const currentFile = crumb.kind === "file";
        // FilePreviewPanel uses this marker to keep the current file visible after path changes.
        return (
          <div
            key={crumb.path || "project"}
            className="flex min-w-0 shrink-0 items-center"
            data-current-file-crumb={currentFile}
          >
            {index > 0 ? (
              <ChevronRight className="mx-1 size-3.5 shrink-0 text-muted-foreground/60" />
            ) : null}
            {currentFile ? (
              (currentFileControl ?? (
                <Tooltip>
                  <TooltipTrigger
                    // A name wider than the crumb strip (`@container` in FilePreviewPanel) ends in an ellipsis.
                    render={
                      <span className="max-w-[min(10rem,calc(100cqw-3rem))] truncate font-medium text-foreground" />
                    }
                  >
                    {crumb.label}
                  </TooltipTrigger>
                  <TooltipPopup side="top">{crumb.path}</TooltipPopup>
                </Tooltip>
              ))
            ) : (
              <Menu
                open={openCrumbPath === crumb.path}
                onOpenChange={(open) => setOpenCrumbPath(open ? crumb.path : null)}
              >
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <MenuTrigger
                        render={
                          <button
                            type="button"
                            aria-label={crumbBrowseLabel(crumb, projectName, gt)}
                            className={cn(
                              "-mx-1 max-w-40 cursor-pointer truncate rounded-sm px-1 py-0.5 text-muted-foreground outline-none",
                              "hover:bg-accent/60 hover:text-foreground data-popup-open:bg-accent/60 data-popup-open:text-foreground",
                              "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                            )}
                          />
                        }
                      />
                    }
                  >
                    {crumb.label}
                  </TooltipTrigger>
                  <TooltipPopup side="top">{crumb.path || projectName}</TooltipPopup>
                </Tooltip>
                {openCrumbPath === crumb.path ? (
                  <FileBreadcrumbPickerMenu
                    key={crumb.path}
                    environmentId={environmentId}
                    cwd={cwd}
                    projectName={projectName}
                    initialDirectoryPath={crumb.path}
                    selectedFilePath={relativePath}
                    onOpenFile={onOpenFile}
                    onRequestClose={() => setOpenCrumbPath(null)}
                  />
                ) : null}
              </Menu>
            )}
          </div>
        );
      })}
    </div>
  );
}
