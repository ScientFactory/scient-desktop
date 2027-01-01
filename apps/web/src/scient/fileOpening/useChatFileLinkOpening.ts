import { useStableCallback } from "~/hooks/useStableCallback";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentFileLinkResolution } from "@t3tools/contracts/fileOpening";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import {
  BrowserPreviewUnavailableError,
  type OpenPreviewMutation,
} from "~/browser/openFileInPreview";
import { workspaceFileHostPath } from "~/components/files/filePath";
import { rightPanelHostRef, startPanelOpen, useRightPanelStore } from "~/rightPanelStore";
import type { usePreparedConnection } from "~/state/session";
import { isAbsolutePath, resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import {
  chatFileLinkResolveInput,
  chatFileOpenPlan,
  claimLinkClick,
  clientPlacedLinkPath,
  linkOpenLocation,
  settleWithin,
  workspaceLocatorAskPath,
  type ChatFileOpenPlan,
} from "./chatFileLinkResolution";
import type { environmentFileLinkResolution } from "./environmentFileState";
import { openEnvironmentFileInPreview } from "./openEnvironmentFileInPreview";

type OpenInPreviewResult = Promise<AtomCommandResult<unknown, unknown>>;

/**
 * Marks a chat link click as the user's latest intent for the thread's panel:
 * a newer link click, or anything done in the panel, supersedes it.
 */
function claimFileLinkClick(threadRef: ScopedThreadRef): () => boolean {
  // As for upstream chat file links, the click counts as a user action on the panel it opens.
  const panelRef = rightPanelHostRef(threadRef);
  const panelKey = scopedThreadKey(panelRef);
  return claimLinkClick({
    claimLatest: () => {
      useRightPanelStore.getState().markUserAction(panelRef);
      return () => scopedThreadKey(rightPanelHostRef(threadRef)) === panelKey;
    },
    readUserActionRevision: () => useRightPanelStore.getState().getUserActionRevision(panelRef),
  });
}

// Longer than the environment's own search bound, so a slow search still answers.
const FILE_LINK_RESOLVE_WAIT_MS = 3_000;
/**
 * Opens an environment file that is not a workspace file, such as a page
 * outside the workspace, in the integrated browser.
 */
export function useChatEnvironmentHtmlPreview<AssetError, PreviewError>(input: {
  readonly threadRef: ScopedThreadRef | undefined;
  readonly preparedConnection: ReturnType<typeof usePreparedConnection>;
  readonly createAssetUrl: Parameters<
    typeof openEnvironmentFileInPreview<AssetError, PreviewError>
  >[0]["createAssetUrl"];
  readonly openPreview: OpenPreviewMutation<PreviewError>;
}) {
  const { threadRef, preparedConnection, createAssetUrl, openPreview } = input;
  const openEnvironmentHtmlInPreview = (path: string, isCurrent?: () => boolean) => {
    if (!threadRef || preparedConnection._tag === "None") {
      return Promise.resolve(
        AsyncResult.failure<void, BrowserPreviewUnavailableError>(
          Cause.fail(
            new BrowserPreviewUnavailableError({
              message: "Environment is not connected.",
            }),
          ),
        ),
      );
    }
    return openEnvironmentFileInPreview({
      threadRef,
      path,
      ...(isCurrent ? { isCurrent } : {}),
      httpBaseUrl: preparedConnection.value.httpBaseUrl,
      createAssetUrl,
      openPreview,
    });
  };
  return useStableCallback(openEnvironmentHtmlInPreview);
}

/**
 * How a chat message's file links open: each click asks the environment that
 * owns the files what the link means, then opens it in the file panel, the
 * media viewer or the integrated browser.
 */
export function useChatFileLinkOpening(input: {
  readonly threadRef: ScopedThreadRef | undefined;
  readonly cwd: string | undefined;
  /** The folder the thread's file panel reads relative paths from, read at click time. */
  readonly readPanelRoot: () => string | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly changedFiles: ReadonlyArray<{ readonly path: string }> | undefined;
  readonly resolveEnvironmentFileLink: (
    target: Parameters<typeof environmentFileLinkResolution>[0],
  ) => Promise<AtomCommandResult<EnvironmentFileLinkResolution, unknown>>;
  /** resolveFilePath finds the host file the link names (ChatMarkdown's resolveHostPath). */
  readonly openMarkdownMedia: (source: string, resolveFilePath?: () => Promise<string>) => void;
  readonly openMarkdownFileInPreview: (
    path: string,
    workspaceRelativePath: string,
    isCurrent?: () => boolean,
  ) => OpenInPreviewResult;
  readonly openEnvironmentHtmlInPreview: (
    path: string,
    isCurrent?: () => boolean,
  ) => OpenInPreviewResult;
  /** Shows a file where the surface opens its links: the side panel, or a dialog over the chat. */
  readonly openFileLink: (
    threadRef: ScopedThreadRef,
    relativePath: string,
    line: number | undefined,
  ) => void;
}) {
  const {
    threadRef,
    cwd,
    openFileLink,
    readPanelRoot,
    environmentId,
    changedFiles,
    resolveEnvironmentFileLink,
    openMarkdownMedia,
    openMarkdownFileInPreview,
    openEnvironmentHtmlInPreview,
  } = input;
  // Only the owning environment can expand home-relative links. Use its location when opening as
  // written; fall back to client placement only if it cannot be asked.
  const planFileLinkOpen = async (
    askedPath: string,
    clientPath: string,
    waitMs = FILE_LINK_RESOLVE_WAIT_MS,
  ): Promise<{ readonly plan: ChatFileOpenPlan; readonly location: string }> => {
    const input = chatFileLinkResolveInput({
      linkPath: askedPath,
      workspaceRoot: cwd,
      changedPaths: changedFiles?.map((file) => file.path) ?? [],
    });
    if (input === null || environmentId === null) {
      return { plan: chatFileOpenPlan(null), location: clientPath };
    }
    const resolution = await settleWithin(
      resolveEnvironmentFileLink({ environmentId, input }).then((result) =>
        result._tag === "Success" ? result.value : null,
      ),
      waitMs,
      null,
    );
    return {
      plan: chatFileOpenPlan(resolution),
      location: linkOpenLocation({ resolution, askedPath, clientPath, workspaceRoot: cwd }),
    };
  };
  // Resolve a missing link only to a unique workspace match; otherwise open as written so the panel
  // can offer choices. Preserve authored ~/ spelling until the owning environment places it.
  const openLinkInPanel = (
    panelPath: string,
    line: number | undefined,
    authoredHomeRelative: boolean,
    isDirectory: boolean,
    findWorkspaceMatch?: () => Promise<string | null>,
  ) => {
    if (!threadRef) return;
    const isCurrentClick = claimFileLinkClick(threadRef);
    const openPanel = startPanelOpen();
    void (async () => {
      const deadline = Date.now() + FILE_LINK_RESOLVE_WAIT_MS;
      const match = findWorkspaceMatch
        ? await settleWithin(findWorkspaceMatch(), FILE_LINK_RESOLVE_WAIT_MS, null)
        : null;
      if (!isCurrentClick()) return;
      const target = match === null ? panelPath : projectPanelPath(match);
      const { plan, location } = await planFileLinkOpen(
        authoredHomeRelative ? target : workspaceLocatorAskPath(target, cwd),
        authoredHomeRelative ? clientPlacedLinkPath(target, cwd) : target,
        Math.max(0, deadline - Date.now()),
      );
      if (!isCurrentClick()) return;
      const openPath = plan.kind === "resolved" ? projectPanelPath(plan.path) : location;
      // Markdown rendered in another checkout (a pull request body) names paths in that checkout.
      const panelRoot = readPanelRoot();
      const shownPath =
        cwd && panelRoot !== undefined && cwd !== panelRoot
          ? resolveWorkspaceFilePath(openPath, cwd)
          : openPath;
      openPanel(() => {
        if (isDirectory) useRightPanelStore.getState().openFile(threadRef, shownPath);
        else openFileLink(threadRef, shownPath, line);
      });
    })();
  };
  const openFileInPanel = (
    panelPath: string,
    line: number | undefined,
    isDirectory: boolean,
    findWorkspaceMatch?: () => Promise<string | null>,
  ) => openLinkInPanel(panelPath, line, false, isDirectory, findWorkspaceMatch);
  const openHomeRelativeLinkInPanel = (
    panelPath: string,
    line: number | undefined,
    isDirectory: boolean,
  ) => openLinkInPanel(panelPath, line, true, isDirectory);
  // Outside media opens in the media viewer when its file exists. A missing
  // one gets the same treatment as any other link, in the file panel. A link
  // the environment takes as written opens the host file it names, which can
  // be in an agent's working directory (resolveHostFilePath).
  const openMarkdownMediaLink = (
    mediaPath: string,
    filePath: string,
    resolveHostFilePath: () => Promise<string>,
    homeRelativePath?: string,
  ) => {
    if (!threadRef) {
      openMarkdownMedia(mediaPath, resolveHostFilePath);
      return;
    }
    const isCurrentClick = claimFileLinkClick(threadRef);
    const openPanel = startPanelOpen();
    void (async () => {
      const { plan, location } = await planFileLinkOpen(homeRelativePath ?? filePath, filePath);
      if (!isCurrentClick()) return;
      if (plan.kind === "as-written") {
        // A home-relative link opens from where the environment says it is:
        // in the files panel when that is inside the workspace, like any
        // other workspace media, otherwise in the media viewer.
        if (location === filePath) openMarkdownMedia(mediaPath, resolveHostFilePath);
        else if (isAbsolutePath(location)) openMarkdownMedia(location, async () => location);
        else openPanel(() => useRightPanelStore.getState().openFile(threadRef, location));
        return;
      }
      const shownPath = plan.kind === "resolved" ? projectPanelPath(plan.path) : location;
      openPanel(() => useRightPanelStore.getState().openFile(threadRef, shownPath));
    })();
  };
  // An HTML link opens in the integrated browser: the page the link names, or
  // the one workspace page it meant. With no single answer it goes to the file
  // panel, which explains and offers the choices.
  const openHtmlLinkInBrowser = async (
    filePath: string,
    workspaceRelativePath: string | null,
    homeRelativePath?: string,
  ): Promise<AtomCommandResult<unknown, unknown>> => {
    const superseded = AsyncResult.success<void, never>(undefined);
    if (!threadRef) return openEnvironmentHtmlInPreview(filePath);
    const isCurrentClick = claimFileLinkClick(threadRef);
    const openPanel = startPanelOpen();
    const clientPath = workspaceRelativePath ?? filePath;
    const { plan, location } = await planFileLinkOpen(homeRelativePath ?? filePath, clientPath);
    if (!isCurrentClick()) return superseded;
    if (plan.kind === "missing") {
      openPanel(() => useRightPanelStore.getState().openFile(threadRef, location));
      return superseded;
    }
    try {
      let opening: OpenInPreviewResult;
      if (plan.kind === "resolved" && cwd) {
        opening = openMarkdownFileInPreview(
          workspaceFileHostPath(plan.path, cwd),
          plan.path,
          isCurrentClick,
        );
      } else if (location !== clientPath) {
        opening =
          cwd && !isAbsolutePath(location)
            ? openMarkdownFileInPreview(
                workspaceFileHostPath(location, cwd),
                location,
                isCurrentClick,
              )
            : openEnvironmentHtmlInPreview(location, isCurrentClick);
      } else {
        opening =
          cwd && workspaceRelativePath
            ? openMarkdownFileInPreview(filePath, workspaceRelativePath, isCurrentClick)
            : openEnvironmentHtmlInPreview(filePath, isCurrentClick);
      }
      const result = await opening;
      return isCurrentClick() ? result : superseded;
    } catch (cause) {
      // A stale failure must not start the file-preview fallback as a new click.
      if (!isCurrentClick()) return superseded;
      throw cause;
    }
  };
  return {
    openFileInPanel: useStableCallback(openFileInPanel),
    openHomeRelativeLinkInPanel: useStableCallback(openHomeRelativeLinkInPanel),
    openMarkdownMediaLink: useStableCallback(openMarkdownMediaLink),
    openHtmlLinkInBrowser: useStableCallback(openHtmlLinkInBrowser),
  };
}
