import { useLayoutEffect } from "react";
import type { FileTree, FileTreeRowDecorationRenderer } from "@pierre/trees";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectDirectoryEntry, ProjectDirectoryView } from "@t3tools/contracts/project";
import { useEffect, useRef, useState, type RefObject } from "react";

import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { T3_PIERRE_ICONS } from "~/pierre-icons";
import { PIERRE_TREE_UNSAFE_CSS } from "~/pierre-tree-theme";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import type { useProjectPathSearch } from "~/state/queries";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  LazyWorkspaceTreeController,
  type LazyWorkspaceTreeSnapshot,
} from "./LazyWorkspaceTreeController";

/** The sprite symbol of Overleaf's mark on a linked folder's row. */
const OVERLEAF_TREE_ICON = "scient-tree-icon-overleaf";

/**
 * The tree's icons plus Overleaf's leaf (Simple Icons, CC0), in the green of
 * Overleaf's own logo, for the mark on linked folders.
 */
export const SCIENT_FILE_BROWSER_TREE_ICONS = {
  ...T3_PIERRE_ICONS,
  // The tree keeps only the first <svg> of a sheet, so the leaf goes inside it.
  spriteSheet: T3_PIERRE_ICONS.spriteSheet.replace(
    "</svg>",
    `<symbol id="${OVERLEAF_TREE_ICON}" viewBox="0 0 24 24"><path fill="#138A07" d="M22.3515.7484C19.1109-.5101 7.365-.982 7.3452 6.0266c-3.4272 2.194-5.6967 5.768-5.6967 9.598a8.373 8.373 0 0 0 13.1225 6.898 8.373 8.373 0 0 0-1.7668-14.7194c-.6062-.2339-1.9234-.6481-2.9753-.559-1.5007.9544-3.3308 2.9155-4.1949 4.8693 2.5894-3.082 7.5046-2.425 9.1937 1.2287 1.6892 3.6538-.9944 7.8237-5.0198 7.7998a5.4995 5.4995 0 0 1-4.1949-1.9328c-1.485-1.7483-1.8678-3.6444-1.5615-5.4975 1.057-6.4947 8.759-10.1894 14.486-11.6094-1.8677.989-5.2373 2.6134-7.5948 4.3837C18.015 9.1382 19.1308 3.345 22.3515.7484z"/></symbol></svg>`,
  ),
};

export const SCIENT_FILE_BROWSER_TREE_UNSAFE_CSS = `${PIERRE_TREE_UNSAFE_CSS}
  :host {
    --trees-font-size-override: var(--scient-font-size-file-tree, 14px);
  }

  /* Keep the real path for selection, drag, and inline rename. Pierre renders
     our two text parts in the decoration lane, beside the ordinary chevron. */
  [data-item-type="folder"]:has([style*="--scient-inbox-label"]):not(:has(input), [data-item-search-match="true"], :has([data-item-search-match="true"])) {
    [data-item-section="content"] { display: none; }
    [data-item-section="decoration"] {
      flex: 1;
      width: auto;
      min-width: 0;
      color: inherit;
      font: inherit;
      > span {
        display: flex;
        justify-content: flex-start;
        align-items: center;
        gap: 6px;
        width: 100%;
        min-width: 0;
      }
      > span::before {
        content: "";
        flex: none;
        width: 16px;
        height: 16px;
        background: var(--primary, currentColor);
        mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-linejoin='round' stroke-width='1.8'%3E%3Cpath d='M2 12l4-8h12l4 8v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 12h6l2 3h4l2-3h6'/%3E%3C/svg%3E") center / contain no-repeat;
      }
      > span > span:first-child { overflow: hidden; text-overflow: ellipsis; }
      > span > span:last-child:not(:empty) {
        margin-inline-start: auto;
        border-radius: 999px;
        background: color-mix(in srgb, currentColor 9%, transparent);
        min-width: 18px;
        padding-inline: 5px;
        text-align: center;
        font-size: 0.82em;
        font-variant-numeric: tabular-nums;
        line-height: 1.5;
      }
    }
  }
  [data-item-type="folder"]:is(:has(input), [data-item-search-match="true"], :has([data-item-search-match="true"])) [data-item-section="decoration"]:has([style*="--scient-inbox-label"]) {
    display: none;
  }
`;

const INITIAL_TREE_SNAPSHOT: LazyWorkspaceTreeSnapshot = {
  entries: new Map(),
  failures: [],
  loadingDirectories: new Set(),
  isPending: true,
  rootError: null,
};

/** Marks rows of files that are read-only in Files with a lock. */
export function scientReadOnlyRowDecoration(
  treeEntriesRef: RefObject<ReadonlyMap<string, ProjectDirectoryEntry>>,
  loadingDirectoriesRef: RefObject<ReadonlySet<string>>,
  /** Folders linked to Overleaf: they carry its mark. */
  overleafFoldersRef: RefObject<ReadonlySet<string>> | undefined,
  resolve: MessageResolver,
): FileTreeRowDecorationRenderer {
  return ({ item, row }) => {
    const relativePath = item.path.replace(/\/$/, "");
    if (
      row.kind === "directory" &&
      treeEntriesRef.current.get(relativePath)?.inboxCount === undefined &&
      row.isExpanded &&
      loadingDirectoriesRef.current.has(relativePath)
    ) {
      return { icon: "t3-tree-icon-loading", title: resolve(msg("Loading…")) };
    }
    const count = treeEntriesRef.current.get(relativePath)?.inboxCount;
    if (row.kind === "directory" && count !== undefined) {
      const label = relativePath.startsWith("Inbox - ")
        ? resolve(msg("Inbox"))
        : (relativePath.split("/").at(-1) ?? relativePath);
      const badge = count > 0 ? String(count) : "";
      return {
        text: badge ? `${label} ${badge}` : label,
        title: relativePath,
        ...(overleafFoldersRef?.current.has(relativePath) ? { icon: OVERLEAF_TREE_ICON } : {}),
        parts: [
          { text: label, color: "var(--scient-inbox-label, currentColor)" },
          { text: badge, color: "var(--trees-fg-muted-override)" },
        ],
      };
    }
    if (row.kind === "directory" && overleafFoldersRef?.current.has(relativePath)) {
      return { icon: OVERLEAF_TREE_ICON, title: resolve(msg("Linked to Overleaf")) };
    }
    return treeEntriesRef.current.get(relativePath)?.readOnly
      ? { icon: "file-tree-icon-lock", title: resolve(msg("Read-only in Files")) }
      : null;
  };
}

/**
 * The workspace tree's state when it loads one directory at a time: the
 * latest snapshot, the folders loaded so far, and the refs the tree reads.
 */
export function useScientLazyWorkspaceTree(directoryView: ProjectDirectoryView) {
  const runListDirectory = useAtomCommand(projectEnvironment.listDirectory, {
    reportDefect: false,
    reportFailure: false,
  });
  const [treeSnapshot, setTreeSnapshot] =
    useState<LazyWorkspaceTreeSnapshot>(INITIAL_TREE_SNAPSHOT);
  const directoryViewRef = useRef(directoryView);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the directory view for the tree controller to read
  useLayoutEffect(() => {
    directoryViewRef.current = directoryView;
  });
  const entryKinds = new Map(
    [...treeSnapshot.entries.values()].map((entry) => [entry.relativePath, entry.kind] as const),
  );
  const loadedDirectoryPaths = [...treeSnapshot.entries.values()]
    .filter((entry) => entry.kind === "directory")
    .map((entry) => `${entry.relativePath}/`);
  const entryKindsRef = useRef<ReadonlyMap<string, ProjectDirectoryEntry["kind"]>>(entryKinds);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring entry kinds for the tree controller to read
  useLayoutEffect(() => {
    entryKindsRef.current = entryKinds;
  });
  const treeEntriesRef = useRef(treeSnapshot.entries);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring tree entries for the tree controller to read
  useLayoutEffect(() => {
    treeEntriesRef.current = treeSnapshot.entries;
  });
  const treeControllerRef = useRef<LazyWorkspaceTreeController | null>(null);
  return {
    runListDirectory,
    treeSnapshot,
    setTreeSnapshot,
    directoryViewRef,
    loadedDirectoryPaths,
    entryKindsRef,
    treeEntriesRef,
    treeControllerRef,
  };
}

/**
 * Loads the tree through a lazy controller for the current workspace and
 * view, and loads the folders of search results before the tree filters to
 * them.
 */
export function useScientLazyWorkspaceTreeLoading({
  model,
  environmentId,
  cwd,
  directoryView,
  isSearching,
  normalizedSearchValue,
  hasCurrentSearch,
  pathSearch,
  tree,
}: {
  model: FileTree;
  environmentId: EnvironmentId;
  cwd: string;
  directoryView: ProjectDirectoryView;
  isSearching: boolean;
  normalizedSearchValue: string;
  hasCurrentSearch: boolean;
  pathSearch: ReturnType<typeof useProjectPathSearch>;
  tree: Pick<
    ReturnType<typeof useScientLazyWorkspaceTree>,
    | "runListDirectory"
    | "setTreeSnapshot"
    | "directoryViewRef"
    | "treeEntriesRef"
    | "treeControllerRef"
  >;
}) {
  const { runListDirectory, setTreeSnapshot, directoryViewRef, treeEntriesRef, treeControllerRef } =
    tree;
  const [primedSearchKey, setPrimedSearchKey] = useState<string | null>(null);
  const searchResultKey =
    hasCurrentSearch && !pathSearch.isPending
      ? JSON.stringify([directoryView, normalizedSearchValue, pathSearch.entries])
      : null;
  const loadDirectory = async (relativeDirectory: string, view: ProjectDirectoryView) => {
    const result = await runListDirectory({
      environmentId,
      input: { cwd, relativeDirectory, view },
    });
    if (result._tag === "Success") return result.value;
    throw squashAtomCommandFailure(result);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the LazyWorkspaceTreeController resource, started on mount and destroyed on unmount
  useEffect(() => {
    setTreeSnapshot(INITIAL_TREE_SNAPSHOT);
    const controller = new LazyWorkspaceTreeController({
      model,
      loadDirectory,
      initialView: directoryViewRef.current,
      onSnapshot: (snapshot) => {
        treeEntriesRef.current = snapshot.entries;
        setTreeSnapshot(snapshot);
      },
    });
    treeControllerRef.current = controller;
    void controller.start();
    return () => {
      controller.destroy();
      if (treeControllerRef.current === controller) treeControllerRef.current = null;
    };
  }, [directoryViewRef, loadDirectory, model, setTreeSnapshot, treeControllerRef, treeEntriesRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the directory view to the imperative tree controller when it changes
  useEffect(() => {
    void treeControllerRef.current?.setView(directoryView);
  }, [directoryView, treeControllerRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- primes search-result paths into the tree controller, ignoring completion after cancel or controller swap
  useEffect(() => {
    if (!isSearching || searchResultKey === null) return;
    if (pathSearch.entries.length === 0) return;

    const controller = treeControllerRef.current;
    if (!controller) return;
    let cancelled = false;
    void controller.primePaths(pathSearch.entries.map((entry) => entry.path)).finally(() => {
      if (cancelled || treeControllerRef.current !== controller) return;
      setPrimedSearchKey(searchResultKey);
    });
    return () => {
      cancelled = true;
    };
  }, [isSearching, pathSearch.entries, searchResultKey, treeControllerRef]);

  const isSearchPending =
    isSearching &&
    (!hasCurrentSearch ||
      pathSearch.isPending ||
      (pathSearch.entries.length > 0 && searchResultKey !== primedSearchKey));
  const openSearchDirectory = (directory: string, hostFolder: boolean) =>
    treeControllerRef.current?.openSearchDirectory(directory, async (parent, child) => {
      if (hostFolder) return true;
      // Search hits can omit the only child and its Git status. Ask T3 about the
      // parent before descending into a potentially large ignored directory.
      if (pathSearch.entries.some((entry) => entry.path === parent && entry.ignored)) return true;
      const known = pathSearch.entries.find((entry) => entry.path === child)?.ignored;
      if (known !== undefined) return !known;
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath: parent } }),
        { refresh: true, reportFailure: false, reportDefect: false },
      );
      return (
        result._tag === "Success" &&
        result.value.entries.some(
          (entry) => entry.path === child && entry.kind === "directory" && !entry.ignored,
        )
      );
    });
  return { isSearchPending, openSearchDirectory };
}
