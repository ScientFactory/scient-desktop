import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { contextMenuSourceOf } from "../../contextMenuSource";
// SCIENT-FORK:START — refresh moved into the Files menu; its icon import went with it
// SCIENT-FORK:END
import type {
  ContextMenuItem as TreeContextMenuItem,
  ContextMenuOpenContext as TreeContextMenuOpenContext,
} from "@pierre/trees";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { FileTree, useFileTree, useFileTreeSearch, useFileTreeSelector } from "@pierre/trees/react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { resolveEventKeys } from "@t3tools/shared/keybindingMatching";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { part, plural, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
// SCIENT-FORK:START — the file actions receive the tree model before paint
import { useLayoutEffect } from "react";
// SCIENT-FORK:END

// SCIENT-FORK:START — the Files bar's buttons and their icons come from Scient's toolbar
// SCIENT-FORK:END
import { cn } from "~/lib/utils";
import { toastManager } from "~/components/ui/toast";
// SCIENT-FORK:START — the Files bar's buttons take their tooltips from Scient's toolbar
// SCIENT-FORK:END
import { useComposerHandleContext } from "~/composerHandleContext";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { useFileContextMenu, type FileContextMenuAction } from "~/fileContextMenu";
import { readLocalApi } from "~/localApi";
// SCIENT-FORK:START — the tree's icons come from SCIENT_FILE_BROWSER_TREE_ICONS
// SCIENT-FORK:END
import { shouldOpenInBrowserByDefault } from "~/scient/fileOpening/fileOpeningPolicy";
// SCIENT-FORK:START
import {
  FILE_SEARCH_LIMIT,
  FileSearchField,
  ScientFileTreeSurface,
  useScientDirectoryView,
  WorkspaceFilesMenu,
} from "~/scient/files/ScientFileBrowserChrome";
import {
  SCIENT_FILE_BROWSER_TREE_ICONS,
  SCIENT_FILE_BROWSER_TREE_UNSAFE_CSS,
  scientReadOnlyRowDecoration,
  useScientLazyWorkspaceTree,
  useScientLazyWorkspaceTreeLoading,
} from "~/scient/files/useScientLazyWorkspaceTree";
// SCIENT-FORK:END
// SCIENT-FORK:START — the Files bar's New and Connect, and a folder's New document
import type { FileTabMode, OpenFileOptions } from "~/rightPanelStore";
import type { ScientToolbarSlot } from "~/scient/files/FileBrowserToolbarActions";
import { useScientFolderActions } from "~/scient/files/useScientFolderActions";
// SCIENT-FORK:END
// SCIENT-FORK:START — file management: new, rename, cut/copy/paste, drag to move, Trash, undo
import { useScientFileActions } from "~/scient/files/useScientFileActions";
// SCIENT-FORK:END
// SCIENT-FORK:START — Overleaf: Connect for a folder, and the mark on linked folders
import { useOverleafTreeMarks } from "~/scient/overleaf/useOverleafFolderConnect";
// SCIENT-FORK:END
import { useProjectPathSearch } from "~/state/queries";
import { pierreTreeStyle, titleClippedPierreTreeRow } from "~/pierre-tree-theme";

import { joinHostPath } from "./filePath";
import { isMarkdownPreviewFile } from "./filePreviewMode";
import { createFileTreeDragMentionController } from "./fileTreeDragMention";
import { resolveFileBrowserSearchValue } from "./fileBrowserSearch";
import {
  areAllDirectoriesExpanded,
  coalesceReentrantCalls,
  readExpandedDirectories,
  setAllDirectoriesExpanded,
  writeExpandedDirectories,
} from "./fileTreeExpansion";
// SCIENT-FORK:START — new documents are listed through useCreateNewDocument
import { refreshProjectEntriesQuery, subscribeProjectFilesRefresh } from "./projectFilesQueryState";
// SCIENT-FORK:END
import { useFileCopy } from "./useFileCopy";
import { useFileDownload } from "./useFileDownload";
import { isMacPlatform } from "~/lib/utils";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { type PreviewAction, subscribePreviewAction } from "../preview/previewActionBus";
import { dismissChatOverlaysIn } from "~/components/chat/dismissChatOverlaysIn";

interface FileBrowserPanelProps {
  environmentId: EnvironmentId;
  cwd: string;
  projectName: string;
  selectedPath: string | null;
  selectedPathRevealId: number;
  onOpenFile: (relativePath: string, tabMode?: FileTabMode) => void;
  // SCIENT-FORK:START — New opens a LaTeX document straight in Visual
  onOpenFileSource: (relativePath: string, line?: number, options?: OpenFileOptions) => void;
  // SCIENT-FORK:END
  onOpenFilePreview?: (relativePath: string) => void;
  onSelectedFilesChange?: (paths: readonly string[]) => void;
  /** Host-folder entries use absolute paths. Avoid full traversal: disable expand-all and search only
   * loaded folders. */
  hostFolder?: boolean;
  onRefreshSelectedFile?: () => void;
  // SCIENT-FORK:START — controls placed before the search field, such as a tab's Back
  scientToolbarLeading?: ScientToolbarSlot;
  // SCIENT-FORK:END
  workspaceMutationId: string | null;
  answersPanelFind?: boolean;
}

// SCIENT-FORK:START — refresh moved into the Files menu (WorkspaceFilesMenu)
// SCIENT-FORK:END

function areSamePaths(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((path) => right.has(path));
}

export default function FileBrowserPanel({
  environmentId,
  cwd,
  projectName,
  selectedPath: requestedPath,
  selectedPathRevealId,
  onOpenFile,
  onOpenFileSource,
  onOpenFilePreview,
  onSelectedFilesChange,
  onRefreshSelectedFile,
  workspaceMutationId,
  hostFolder = false,
  // SCIENT-FORK:START
  scientToolbarLeading,
  // SCIENT-FORK:END
  answersPanelFind = false,
}: FileBrowserPanelProps) {
  const selectedPath =
    requestedPath && !hostFolder ? projectEntryPath(requestedPath) : requestedPath;
  const hostEntryPath = (path: string) => joinHostPath(cwd, path);
  const panelPath = hostFolder ? hostEntryPath : projectPanelPath;
  const gt = useGT();
  const messages = useMessages();
  const { resolvedTheme } = useTheme();
  const composerRef = useComposerHandleContext();
  const downloadFile = useFileDownload(environmentId);
  const copyFile = useFileCopy(environmentId);
  // SCIENT-FORK:START — file visibility view and the lazily loaded tree
  const { directoryView, changeDirectoryView } = useScientDirectoryView(environmentId, cwd);
  const {
    treeSnapshot,
    loadedDirectoryPaths,
    entryKindsRef,
    treeEntriesRef,
    treeControllerRef,
    ...lazyTree
  } = useScientLazyWorkspaceTree(directoryView);
  // SCIENT-FORK:END
  const [searchValue, setSearchValue] = useState("");
  const { query: searchQuery, normalizedQuery: normalizedSearchValue } =
    resolveFileBrowserSearchValue(searchValue);
  const isSearching = normalizedSearchValue.length > 0;
  const pathSearch = useProjectPathSearch(
    { environmentId, cwd: hostFolder ? null : cwd, query: searchQuery },
    FILE_SEARCH_LIMIT,
    undefined,
    messages,
  );
  const hasCurrentSearch = pathSearch.searchedQuery === normalizedSearchValue;
  const view = useOwnerWindow();
  const fileContextMenu = useFileContextMenu(environmentId);
  const syncingSelectionRef = useRef(false);
  const selectedFilesRef = useRef<readonly string[]>([]);
  const treeSelectionPathRef = useRef<string | null>(null);
  // SCIENT-FORK:START — New document and Connect for a folder (scient/files)
  const folderActions = useScientFolderActions({
    inbox: treeSnapshot.inbox,
    projectName,
    environmentId,
    cwd,
    selectedPath,
    entryKinds: entryKindsRef,
    treeEntries: treeEntriesRef,
    hostFolder,
    onOpenFileSource,
  });
  const fileActions = useScientFileActions({
    environmentId,
    cwd,
    hostFolder,
    treeEntries: treeEntriesRef,
    treeController: treeControllerRef,
    // Renaming selects the entry; that selection must not open it.
    quietSelection: () => {
      syncingSelectionRef.current = true;
      queueMicrotask(() => {
        syncingSelectionRef.current = false;
      });
    },
  });
  // SCIENT-FORK:END
  const searchSelectionPathRef = useRef<string | null>(null);
  const handledRevealRef = useRef<{ path: string; revealId: number } | null>(null);
  // Tree path of the revealed row. Folders restored or loaded later insert rows above it, so each
  // path update scrolls to it again until the user takes over the scroll position.
  const followedRevealRef = useRef<string | null>(null);

  // Shadow-DOM row rects are unreliable; capture the composed contextmenu event's viewport position.
  const contextMenuPointerRef = useRef<{
    x: number;
    y: number;
    at: number;
    source: ContextMenuSource;
  } | null>(null);

  const showEntryContextMenu = useStableCallback(
    (item: TreeContextMenuItem, context: TreeContextMenuOpenContext) => {
      const api = readLocalApi();
      if (!api) {
        context.close();
        return;
      }
      const relativePath = item.path.replace(/\/$/, "");
      const mention = serializeComposerFileLink(panelPath(relativePath));
      const pointer = contextMenuPointerRef.current;
      const pointerIsFresh = pointer !== null && performance.now() - pointer.at < 1000;
      const anchorRect = context.anchorElement.getBoundingClientRect();
      const position = pointerIsFresh
        ? { x: pointer.x, y: pointer.y }
        : { x: anchorRect.left, y: anchorRect.bottom };
      const fileTarget = {
        environmentId,
        filePath: relativePath,
        workspaceRoot: cwd,
        isDirectory: item.kind === "directory",
      };
      const fileMenuItems = fileContextMenu.buildItems(fileTarget);
      // SCIENT-FORK:START — the file management groups around the upstream items
      const manageItems = fileActions.menuItems(item.path);
      const inboxItems = folderActions.inboxItems(relativePath);
      // SCIENT-FORK:END
      const isFile = entryKindsRef.current.get(relativePath) === "file";
      const selectedFiles = selectedFilesRef.current;
      const downloadPaths = selectedFiles.includes(item.path) ? selectedFiles : [item.path];
      const count = downloadPaths.length;
      const canOpenPreview =
        onOpenFilePreview !== undefined && isFile && isMarkdownPreviewFile(relativePath);
      // The app menu owns focus; the tree's outside-click handler would dismiss it before click.
      context.close({ restoreFocus: !pointerIsFresh });
      void settlePromise(async () => {
        const clicked = await api.contextMenu.show(
          [
            // SCIENT-FORK:START — Inbox actions for this folder.
            ...inboxItems,
            // SCIENT-FORK:END
            ...(isFile ? [{ id: "open-in-new-tab", label: gt`Open in new tab` }] : []),
            ...(canOpenPreview ? [{ id: "open-preview", label: gt`Open preview` }] : []),
            // SCIENT-FORK:START — Open with lists every app the computer offers
            ...(await fileActions.withOpenWith(item.path, fileMenuItems)).map((entry, index) =>
              index === 0 && inboxItems.length > 0 ? { ...entry, separatorBefore: true } : entry,
            ),
            // SCIENT-FORK:END
            // SCIENT-FORK:START — files that open rendered by default can open as source;
            // then Add to chat, new items (start a document in, or connect, this folder), and edit
            ...(shouldOpenInBrowserByDefault(relativePath)
              ? ([{ id: "open-source", label: gt`Open source` }] as const)
              : []),
            { id: "add-to-chat", label: gt`Add to chat`, separatorBefore: true },
            // Copy mention sits under Copy when Files manages entries.
            ...(manageItems.copiesMention
              ? []
              : [
                  { id: "copy-path", label: gt`Copy path` },
                  { id: "copy-mention", label: gt`Copy mention` },
                ]),
            ...(downloadFile && item.kind !== "directory"
              ? [
                  {
                    id: "download",
                    label:
                      count > 1
                        ? gt`${plural({ count }, { one: part`Download ${{ count }} file`, other: part`Download ${{ count }} files` })}`
                        : gt({ context: "verb, saves a file" })`Download`,
                  },
                ]
              : []),
            ...(copyFile && item.kind !== "directory"
              ? [{ id: "copy-file", label: gt`Copy file` }]
              : []),
            ...manageItems.create,
            ...folderActions.menuItems(item.path),
            ...manageItems.edit,
            // SCIENT-FORK:END
            // SCIENT-FORK:START — Move to Trash last, set apart
            ...manageItems.trash,
            // SCIENT-FORK:END
          ],
          position,
          pointerIsFresh ? pointer.source : undefined,
        );
        if (clicked === null) return;
        // SCIENT-FORK:START
        if (fileActions.handleMenuChoice(clicked)) return;
        if (folderActions.handleMenuChoice(clicked, relativePath)) return;
        // SCIENT-FORK:END
        // Open-with submenu ids are absent from the top-level item list.
        const isFileMenuAction =
          fileMenuItems.some((entry) => entry.id === clicked) || clicked.startsWith("editor:");
        if (isFileMenuAction) {
          await fileContextMenu.activate(clicked as FileContextMenuAction, fileTarget);
          return;
        }
        if (clicked === "open-in-new-tab") {
          onOpenFile(panelPath(relativePath), "kept");
          return;
        }
        if (clicked === "open-preview") {
          onOpenFilePreview?.(panelPath(relativePath));
          return;
        }
        // SCIENT-FORK:START
        if (clicked === "open-source") {
          onOpenFileSource(panelPath(relativePath));
          return;
        }
        // SCIENT-FORK:END
        if (clicked === "download") {
          downloadFile?.(cwd, downloadPaths.map(panelPath));
          return;
        }
        if (clicked === "copy-file") {
          copyFile?.(cwd, projectPanelPath(relativePath));
          return;
        }
        if (clicked === "copy-path" || clicked === "copy-mention") {
          const copyingPath = clicked === "copy-path";
          try {
            await writeTextToClipboard(copyingPath ? joinHostPath(cwd, relativePath) : mention);
          } catch (error) {
            toastManager.add({
              type: "error",
              title: copyingPath ? gt`Failed to copy path` : gt`Failed to copy mention`,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            });
          }
          return;
        }
        if (clicked === "add-to-chat") {
          const composer = composerRef?.current;
          if (!composer) {
            toastManager.add({
              type: "error",
              title: gt`Unable to add to chat`,
              description: gt`Open a chat for this project and try again.`,
            });
            return;
          }
          const inserted = composer.insertTextAtEnd(`${mention} `, { ensureLeadingBoundary: true });
          if (!inserted) {
            toastManager.add({
              type: "error",
              title: gt`Unable to add to chat`,
              description: gt`The chat isn't ready to accept input right now.`,
            });
            return;
          }
          dismissChatOverlaysIn(view);
        }
      }).then((result) => {
        if (!AsyncResult.isSuccess(result)) throw Cause.squash(result.cause);
      });
    },
  );

  const loadingDirectoriesRef = useRef(treeSnapshot.loadingDirectories);
  // SCIENT-FORK:START — folders linked to Overleaf, read by the row marks
  const overleafFoldersRef = useRef<ReadonlySet<string>>(new Set());
  // SCIENT-FORK:END
  const stablePanelPath = useStableCallback(panelPath);
  const [dragMention] = useState(() =>
    createFileTreeDragMentionController({ mentionPath: stablePanelPath }),
  );
  const handleSelectionChange = useStableCallback((selectedPaths: ReadonlyArray<string>) => {
    // Update drag selection even for reveals so subsequent drags cannot use stale paths.
    dragMention.handleSelectionChange(selectedPaths);
    selectedFilesRef.current = selectedPaths.filter((path) => !path.endsWith("/"));
    onSelectedFilesChange?.(selectedFilesRef.current.map(panelPath));
    if (syncingSelectionRef.current) return;
    if (dragMention.isDragInProgress()) return;
    const selectedPath = selectedPaths.at(-1)?.replace(/\/$/, "");
    // SCIENT-FORK:START
    if (selectedPath) folderActions.rememberSelection(selectedPath);
    // SCIENT-FORK:END
    if (selectedPath && entryKindsRef.current.get(selectedPath) !== "directory") {
      treeSelectionPathRef.current = selectedPath;
      onOpenFile(panelPath(selectedPath), "preview");
    }
  });
  const { model } = useFileTree({
    composition: {
      contextMenu: {
        triggerMode: "right-click",
        onOpen: (item, context) => {
          showEntryContextMenu(item, context);
        },
      },
    },
    // SCIENT-FORK:START — drag to move (⌥ to copy) and rename in place
    ...fileActions.treeOptions,
    // SCIENT-FORK:END
    density: "compact",
    fileTreeSearchMode: "hide-non-matches",
    flattenEmptyDirectories: false,
    initialExpansion: "closed",
    // SCIENT-FORK:START — the tree's icons include Overleaf's mark for linked folders
    icons: SCIENT_FILE_BROWSER_TREE_ICONS,
    // SCIENT-FORK:END
    onSelectionChange: handleSelectionChange,
    paths: [],
    // SCIENT-FORK:START — preserve upstream first-load feedback and read-only locks
    renderRowDecoration: (context) =>
      scientReadOnlyRowDecoration(
        treeEntriesRef,
        loadingDirectoriesRef,
        overleafFoldersRef,
        messages,
      )(context),
    // SCIENT-FORK:END
    search: false,
    unsafeCSS: SCIENT_FILE_BROWSER_TREE_UNSAFE_CSS,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- makes the Pierre tree model re-render row decorations when loading directories change
  useEffect(() => {
    const next = treeSnapshot.loadingDirectories;
    if (areSamePaths(loadingDirectoriesRef.current, next)) return;
    loadingDirectoriesRef.current = next;
    model.setComposition(model.getComposition());
  }, [model, treeSnapshot.loadingDirectories]);
  // SCIENT-FORK:START — file management acts on the tree it configured
  const attachFileActionsModel = fileActions.attachModel;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the tree model to the file actions, whose options the model was built from
  useLayoutEffect(() => attachFileActionsModel(model), [attachFileActionsModel, model]);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Overleaf's mark on linked folders, redrawn when links change
  const redrawRowMarks = useStableCallback(() => model.setComposition(model.getComposition()));
  useOverleafTreeMarks({
    environmentId,
    cwd,
    enabled: !hostFolder,
    foldersRef: overleafFoldersRef,
    onFoldersChanged: redrawRowMarks,
  });
  // SCIENT-FORK:END
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the selection lives in the Pierre tree model, which is gone once this panel unmounts
  useEffect(() => () => onSelectedFilesChange?.([]), [onSelectedFilesChange]);
  const treeSearch = useFileTreeSearch(model);
  const allLoadedDirectoriesExpanded = useFileTreeSelector(model, (currentModel) =>
    areAllDirectoriesExpanded(currentModel, loadedDirectoryPaths),
  );
  const toggleLoadedDirectories = () => {
    setAllDirectoriesExpanded(model, loadedDirectoryPaths, !allLoadedDirectoriesExpanded);
  };
  // SCIENT-FORK:START — load the tree lazily and prime it for search results
  const { isSearchPending, openSearchDirectory } = useScientLazyWorkspaceTreeLoading({
    model,
    environmentId,
    cwd,
    directoryView,
    isSearching,
    normalizedSearchValue,
    hasCurrentSearch,
    pathSearch,
    tree: { treeControllerRef, treeEntriesRef, ...lazyTree },
  });
  // SCIENT-FORK:END
  // SCIENT-FORK:START — upstream's remembered folders on Scient's lazy tree, whose
  // controller loads each folder once it is expanded.
  const expandedPathsRef = useRef(new Set<string>());
  const expansionRoot = `${environmentId}:${cwd}`;
  // Folders expanded when the panel last unmounted; each reopens once lazy loading lists it.
  const [pendingExpandedPaths] = useState(() => new Set(readExpandedDirectories(expansionRoot)));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the Pierre tree model to reopen and remember expanded folders
  useEffect(() => {
    const currentPaths = new Set(loadedDirectoryPaths);
    for (const path of expandedPathsRef.current) {
      if (!currentPaths.has(path)) expandedPathsRef.current.delete(path);
    }
    // Restoring calls item.expand(), which notifies subscribers synchronously.
    const rememberExpanded = coalesceReentrantCalls(() => {
      if (model.isSearchOpen()) return;
      let changed = false;
      for (const path of loadedDirectoryPaths) {
        const item = model.getItem(path);
        if (item?.isDirectory() && pendingExpandedPaths.delete(path) && "expand" in item) {
          item.expand();
        }
        if (item?.isDirectory() && "isExpanded" in item && item.isExpanded()) {
          if (!expandedPathsRef.current.has(path)) {
            expandedPathsRef.current.add(path);
            changed = true;
          }
        } else if (expandedPathsRef.current.delete(path)) {
          changed = true;
        }
      }
      if (changed) {
        writeExpandedDirectories(expansionRoot, [
          ...expandedPathsRef.current,
          ...pendingExpandedPaths,
        ]);
      }
    });
    rememberExpanded();
    return model.subscribe(rememberExpanded);
  }, [expansionRoot, loadedDirectoryPaths, model, pendingExpandedPaths]);
  // SCIENT-FORK:END

  // SCIENT-FORK:START — Scient's lazy tree applies each folder's listing before it emits a snapshot.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the imperative Pierre tree back to the revealed row after folders above it load
  useEffect(() => {
    const followed = followedRevealRef.current;
    if (followed === null || treeSnapshot.entries.size === 0) return;
    model.scrollToPath(followed, { focus: false, offset: "center" });
  }, [model, treeSnapshot]);
  // SCIENT-FORK:END
  const stopFollowingReveal = () => {
    followedRevealRef.current = null;
  };
  const handleSearchValueChange = (value: string) => {
    if (!isSearching && value.trim().length > 0) {
      // Starting a search must not look like an external file selection.
      // Keep the file that was already open as this search session's anchor.
      searchSelectionPathRef.current = selectedPath;
    }
    if (value.trim().length === 0) {
      if (searchSelectionPathRef.current === selectedPath) handledRevealRef.current = null;
      searchSelectionPathRef.current = null;
      model.closeSearch();
    } else {
      model.setSearch(value);
    }
    setSearchValue(value);
  };
  const handleSearchClose = () => {
    if (searchSelectionPathRef.current === selectedPath) handledRevealRef.current = null;
    searchSelectionPathRef.current = null;
    model.closeSearch();
    setSearchValue("");
  };
  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusSearch = () => {
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  };
  const onPanelAction = useEffectEvent((action: PreviewAction) => {
    // Hidden panel tabs stay mounted; only the visible Files tab answers.
    if (action === "find" && searchInputRef.current?.getClientRects().length) focusSearch();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the panel find command, which fires while focus is anywhere in the right panel
  useEffect(() => {
    if (!answersPanelFind) return;
    return subscribePreviewAction(onPanelAction, view);
  }, [answersPanelFind, view]);
  const endRowDrag = () =>
    dragMention.handleDragEnd(
      (path) => model.getItem(path)?.deselect(),
      (path) => model.getItem(path)?.select(),
    );
  const refreshEntries = () => {
    void treeControllerRef.current?.refresh();
    refreshProjectEntriesQuery(environmentId, cwd);
    if (isSearching) pathSearch.refresh();
  };
  useWorkspaceMutationRefresh({
    mutationId: workspaceMutationId,
    refresh: refreshEntries,
    resourceKey: `files:${environmentId}:${cwd}`,
  });
  // Folders also change outside Scient, and nothing tells the tree when they do.
  const refreshOnReturn = useEffectEvent(refreshEntries);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window focus so the tree catches up with changes made in other apps
  useEffect(() => {
    let away = false;
    const onBlur = () => {
      away = true;
    };
    const onFocus = () => {
      if (away) refreshOnReturn();
      away = false;
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  const handleRefresh = () => {
    refreshEntries();
    onRefreshSelectedFile?.();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to project file refresh requests for this workspace
  useEffect(
    () => subscribeProjectFilesRefresh(environmentId, cwd, refreshEntries),
    [environmentId, cwd, refreshEntries],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals an externally selected path in the Pierre tree model by expanding, selecting and scrolling
  useEffect(() => {
    if (!selectedPath) {
      handledRevealRef.current = null;
      followedRevealRef.current = null;
      return;
    }
    const revealRequest = { path: selectedPath, revealId: selectedPathRevealId };
    if (isSearching) {
      const selectedInTree = model
        .getSelectedPaths()
        .some((path) => path.replace(/\/$/, "") === selectedPath);
      if (selectedInTree && treeSelectionPathRef.current === selectedPath) {
        treeSelectionPathRef.current = null;
        searchSelectionPathRef.current = selectedPath;
        handledRevealRef.current = revealRequest;
      } else if (searchSelectionPathRef.current === selectedPath) {
        handledRevealRef.current = revealRequest;
      } else {
        searchSelectionPathRef.current = null;
        model.closeSearch();
        setSearchValue("");
      }
      return;
    }
    const handledReveal = handledRevealRef.current;
    // Branch refreshes update metadata; replaying handled reveals would steal focus from the user's work.
    if (
      handledReveal?.path === revealRequest.path &&
      handledReveal.revealId === revealRequest.revealId
    ) {
      return;
    }
    let cancelled = false;
    void treeControllerRef.current?.ensurePath(selectedPath).then((found) => {
      if (cancelled || !found) return;
      // The listing can land before React updates the ref; the controller already has it.
      const selectedKind =
        treeControllerRef.current?.entryKind(selectedPath) ??
        entryKindsRef.current.get(selectedPath);
      if (selectedKind === undefined) return;
      const selectedTreePath = selectedKind === "directory" ? `${selectedPath}/` : selectedPath;
      const selectedItem = model.getItem(selectedTreePath);
      if (!selectedItem) return;

      // Reveal only external selections; tree selections are visible and re-revealing would close search.
      const selectedInTree = model
        .getSelectedPaths()
        .some((path) => path.replace(/\/$/, "") === selectedPath);
      if (selectedInTree && treeSelectionPathRef.current === selectedPath) {
        treeSelectionPathRef.current = null;
        handledRevealRef.current = revealRequest;
        followedRevealRef.current = null;
        return;
      }
      treeSelectionPathRef.current = null;
      handledRevealRef.current = revealRequest;

      syncingSelectionRef.current = true;
      for (const path of model.getSelectedPaths()) {
        model.getItem(path)?.deselect();
      }
      if ("expand" in selectedItem) selectedItem.expand();
      selectedItem.select();
      model.scrollToPath(selectedTreePath, { focus: true, offset: "center" });
      followedRevealRef.current = selectedTreePath;
      queueMicrotask(() => {
        syncingSelectionRef.current = false;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [entryKindsRef, isSearching, model, selectedPath, selectedPathRevealId, treeControllerRef]);

  const currentSearchError = hasCurrentSearch ? pathSearch.error : null;
  const hideTreeForSearch = isSearching && treeSearch.matchingPaths.length === 0;

  return (
    // SCIENT-FORK: Scient's reading UI scopes this panel.
    <div
      className="scient-reading-ui flex min-h-0 flex-1 flex-col bg-background"
      data-file-browser-panel={`${environmentId}:${cwd}`}
      data-panel-find-responder={answersPanelFind ? "" : undefined}
      // Capture runs before the tree's shadow-internal row handler opens the menu.
      onContextMenuCapture={(event) => {
        contextMenuPointerRef.current = {
          x: event.clientX,
          y: event.clientY,
          at: event.timeStamp,
          source: contextMenuSourceOf(event),
        };
      }}
      // Capture dragstart before the tree selects the row so selection sees the drag flag.
      onDragStartCapture={(event) => dragMention.handleDragStart(event.nativeEvent)}
      // The tree cancels row drags during a search, and a cancelled drag gets no dragend.
      onDragStart={(event) => {
        if (event.isDefaultPrevented()) endRowDrag();
      }}
      onDragEnd={endRowDrag}
      onWheel={stopFollowingReveal}
      onPointerDown={() => {
        stopFollowingReveal();
        // A dragged row that left the DOM, such as by scrolling away, never gets its dragend.
        endRowDrag();
      }}
      onTouchStart={stopFollowingReveal}
      onKeyDown={(event) => {
        stopFollowingReveal();
        const isModPressed = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
        if (isModPressed && !event.altKey && !event.shiftKey && resolveEventKeys(event).has("f")) {
          event.preventDefault();
          focusSearch();
          return;
        }
        // SCIENT-FORK: file shortcuts in the tree.
        fileActions.onKeyDown(event);
      }}
      // SCIENT-FORK:START — ⌥ while dragging to copy, and drops from outside
      onKeyDownCapture={fileActions.onKeyDownCapture}
      onBlur={fileActions.onBlur}
      onDragOverCapture={fileActions.onDragOver}
      onDragOver={fileActions.externalDrop.onDragOver}
      onDragLeave={fileActions.externalDrop.onDragLeave}
      onDrop={fileActions.externalDrop.onDrop}
      // SCIENT-FORK:END
    >
      <div
        className="@container/file-browser-header flex h-10 min-h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2 in-data-[preview-panel-mode=inline]:mb-2 in-data-[preview-panel-mode=inline]:h-8 in-data-[preview-panel-mode=inline]:min-h-8 in-data-[preview-panel-mode=inline]:border-b-transparent in-data-[preview-panel-mode=inline]:pt-1"
        data-surface-subheader
      >
        {/* SCIENT-FORK:START — search first, then New and Connect (useScientFolderActions);
            refresh and expand-all live in the Files menu. */}
        {scientToolbarLeading}
        <FileSearchField
          ref={searchInputRef}
          name="project-files-search"
          ariaLabel={gt`Search ${{ projectName }} files`}
          value={searchValue}
          onValueChange={handleSearchValueChange}
          onClose={handleSearchClose}
        />
        {folderActions.toolbarButtons}
        <WorkspaceFilesMenu
          onAddInbox={folderActions.addInbox}
          view={directoryView}
          onViewChange={changeDirectoryView}
          refresh={{
            pending: treeSnapshot.isPending || isSearchPending,
            onRefresh: handleRefresh,
          }}
          folders={
            loadedDirectoryPaths.length > 0 && !hostFolder
              ? { allExpanded: allLoadedDirectoriesExpanded, onToggle: toggleLoadedDirectories }
              : undefined
          }
        />
        {/* SCIENT-FORK:END */}
      </div>
      {/* SCIENT-FORK:START — lazy tree load and search status around the tree */}
      <ScientFileTreeSurface
        treeSnapshot={treeSnapshot}
        onRetryDirectory={(relativeDirectory) =>
          void treeControllerRef.current?.retry(relativeDirectory)
        }
        isSearching={isSearching}
        isSearchPending={isSearchPending}
        currentSearchError={currentSearchError}
        hasCurrentSearch={hasCurrentSearch}
        searchTruncated={pathSearch.truncated}
        matchingPathCount={treeSearch.matchingPaths.length}
        hideTreeForSearch={hideTreeForSearch}
        normalizedSearchValue={normalizedSearchValue}
      >
        {/* SCIENT-FORK:END */}
        <FileTree
          model={model}
          aria-label={gt`${{ projectName }} files`}
          className={cn("min-h-0 flex-1 overflow-hidden", hideTreeForSearch && "invisible")}
          onClickCapture={(event) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey ||
              event.altKey ||
              dragMention.isDragInProgress()
            ) {
              return;
            }
            const row = event.nativeEvent
              .composedPath()
              .find((node) => node instanceof HTMLElement && node.hasAttribute("data-item-path"));
            const path = row instanceof HTMLElement ? row.getAttribute("data-item-path") : null;
            if (!path) return;
            if (path.endsWith("/")) {
              const item = model.getItem(path);
              if (model.isSearchOpen() && item && "isExpanded" in item && !item.isExpanded()) {
                void openSearchDirectory(path.slice(0, -1), hostFolder);
              }
              return;
            }
            // Pierre emits no change for its sole selected row; read before the click to avoid double opens.
            const selected = model.getSelectedPaths();
            if (selected.length !== 1 || selected[0] !== path) return;
            if (entryKindsRef.current.get(path) !== "file") return;
            treeSelectionPathRef.current = path;
            onOpenFile(panelPath(path), event.detail >= 2 ? "kept" : "preview");
          }}
          style={pierreTreeStyle(resolvedTheme)}
          onPointerOver={titleClippedPierreTreeRow}
        />
        {/* SCIENT-FORK:START */}
        {fileActions.dropOverlay}
      </ScientFileTreeSurface>
      {folderActions.dialog}
      {fileActions.dialog}
      {/* SCIENT-FORK:END */}
    </div>
  );
}
