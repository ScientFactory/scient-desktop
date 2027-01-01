import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { isHostPath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { lazy, Suspense, type ComponentProps, type ReactNode } from "react";

import { FileExplorerPane } from "~/components/files/FileExplorerPane";
import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { type ThreadWorkspace, useThreadFilesMutationId } from "~/hooks/useWorkspaceRevision";
import { useWindowPreference } from "~/scient/multiWindow/windowPreferences";
import { shortcutLabelForCommand } from "~/keybindings";
import type { OpenFileOptions, RightPanelSurface } from "~/rightPanelStore";
import {
  RENDER_MARKDOWN_STORAGE_KEY,
  SCIENT_DEFAULT_FILE_EXPLORER_OPEN,
  SCIENT_DEFAULT_RENDER_MARKDOWN,
} from "~/scient/fileOpening/fileOpeningPolicy";

import { ScientFilesIcon } from "./ScientRightPanelSurfaceIcon";
import { SurfaceErrorBoundary } from "./SurfaceErrorBoundary";

const FileBrowserPanel = lazy(() => import("~/components/files/FileBrowserPanel"));

/**
 * The file viewer's own file list keeps its open state under this key, so one
 * switch shows or hides the file list beside every tab.
 */
const PANEL_FILES_STORAGE_KEY = "t3code.fileExplorerOpen";

export function usePanelFilesOpen() {
  return useWindowPreference(
    PANEL_FILES_STORAGE_KEY,
    SCIENT_DEFAULT_FILE_EXPLORER_OPEN,
    Schema.Boolean,
  );
}

/**
 * Tabs that get the panel's file list beside them. A project file draws its own
 * list in the file viewer, Diff has its own file list, Files is the tree itself,
 * and a New tab offers Files as a card.
 */
function panelFilesColumnApplies(surface: RightPanelSurface | null | undefined): boolean {
  if (!surface) return false;
  if (surface.kind === "scient") return surface.module !== "new-tab";
  return surface.kind !== "diff" && surface.kind !== "files" && surface.kind !== "file";
}

/** Tabs where the switch does something: the ones above and project files. */
export function panelFilesToggleApplies(surface: RightPanelSurface | null | undefined): boolean {
  if (surface?.kind === "file") return !surface.attachment && !isHostPath(surface.relativePath);
  return panelFilesColumnApplies(surface);
}

/** The tab strip's switch for the file list. */
export function PanelFilesToggle(props: {
  readonly surface: RightPanelSurface | null | undefined;
  readonly keybindings: ResolvedKeybindingsConfig;
}) {
  const [open, setOpen] = usePanelFilesOpen();
  const gt = useGT();
  if (!panelFilesToggleApplies(props.surface)) return null;
  const shortcut = shortcutLabelForCommand(props.keybindings, "rightPanel.toggleFiles");
  const label = open ? gt`Hide files` : gt`Show files`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            aria-pressed={open}
            className="shrink-0 self-center"
            size="icon-sm"
            variant="ghost-muted"
            onClick={() => setOpen(!open)}
          />
        }
      >
        <ScientFilesIcon className="size-3.75" />
      </TooltipTrigger>
      <TooltipPopup>
        {label}
        {shortcut ? <Kbd className="ms-2">{shortcut}</Kbd> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * A tab's page with the project's file list beside it, when the list is on and
 * the tab takes it. A panel too narrow for both shows the page alone.
 */
export function PanelFilesLayout(props: {
  readonly surface: RightPanelSurface | null | undefined;
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly projectName: string | null;
  readonly workspaceMutationId: string | null;
  readonly onOpenFile: (relativePath: string) => void;
  readonly onOpenFileSource: (
    relativePath: string,
    line?: number,
    options?: OpenFileOptions,
  ) => void;
  readonly children: ReactNode;
}) {
  const [open] = usePanelFilesOpen();
  // A tab whose page throws fails alone; the tab strip, the file list and chat keep working.
  const page = (
    <SurfaceErrorBoundary
      resetKeys={[
        props.environmentId,
        props.cwd,
        props.surface?.id,
        props.surface?.kind === "file" ? props.surface.relativePath : null,
      ]}
    >
      {props.children}
    </SurfaceErrorBoundary>
  );
  // The file viewer's Markdown view choice, so Open preview opens the file rendered.
  const [, setRenderMarkdownPreferred] = useWindowPreference(
    RENDER_MARKDOWN_STORAGE_KEY,
    SCIENT_DEFAULT_RENDER_MARKDOWN,
    Schema.Boolean,
  );
  // Keep the page under the same parents when a tab gains or loses the Files column.
  // Without a column, these wrappers must not add layout boxes.
  const showFiles =
    open && panelFilesColumnApplies(props.surface) && props.cwd && props.projectName !== null;
  return (
    <div className={showFiles ? "@container/panel-files flex min-h-0 flex-1" : "contents"}>
      <div
        className={
          showFiles
            ? "flex min-h-0 min-w-0 flex-1 @max-[30rem]/panel-files:[&>aside]:hidden"
            : "contents"
        }
      >
        <div className={showFiles ? "flex min-h-0 min-w-0 flex-1 flex-col" : "contents"}>
          {page}
        </div>
        {showFiles ? (
          <FileExplorerPane resizable>
            <Suspense fallback={null}>
              <FileBrowserPanel
                key={`${props.environmentId}:${props.cwd}`}
                environmentId={props.environmentId}
                cwd={props.cwd}
                projectName={props.projectName}
                selectedPath={null}
                selectedPathRevealId={0}
                onOpenFile={props.onOpenFile}
                onOpenFileSource={props.onOpenFileSource}
                onOpenFilePreview={(path) => {
                  setRenderMarkdownPreferred(true);
                  props.onOpenFile(path);
                }}
                workspaceMutationId={props.workspaceMutationId}
              />
            </Suspense>
          </FileExplorerPane>
        ) : null}
      </div>
    </div>
  );
}

export function ThreadPanelFilesLayout({
  workspace,
  filesHead,
  ...props
}: Omit<ComponentProps<typeof PanelFilesLayout>, "workspaceMutationId"> & {
  readonly workspace: ThreadWorkspace;
  readonly filesHead: string | null;
}) {
  return (
    <PanelFilesLayout
      {...props}
      workspaceMutationId={useThreadFilesMutationId(workspace.detailRef, filesHead)}
    />
  );
}
