import type { EnvironmentId } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { isHostPath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { msg, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { anchoredToastManager, toastManager } from "~/components/ui/toast";
import { namedClipboardTarget, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { readLocalApi } from "~/localApi";
import {
  chatFileLinkResolveInput,
  clientPlacedLinkPath,
  isHomeRelativeLink,
  linkOpenLocation,
  settleWithin,
  workspaceLocatorAskPath,
} from "~/scient/fileOpening/chatFileLinkResolution";
import { environmentFileLinkResolution } from "~/scient/fileOpening/environmentFileState";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import type { ScientMarkdownLinkCopyRequest, ScientMarkdownLinkKind } from "./linkContextMenu";
import {
  resolveMarkdownHostLinkPath,
  resolveMarkdownUrlPath,
  resolveWikiLinkPath,
} from "./workspacePaths";

// Longer than the environment's own search bound, so a slow search still answers.
const FILE_LINK_RESOLVE_WAIT_MS = 3_000;

/** The file path a link destination names: without its query or fragment, escapes decoded. */
function decodedLinkPath(destination: string): string | null {
  const suffixStart = destination.search(/[?#]/u);
  try {
    return decodeURIComponent(suffixStart < 0 ? destination : destination.slice(0, suffixStart));
  } catch {
    return null;
  }
}

const LINK_FEEDBACK_TIMEOUT_MS = 1_800;

function workspacePathParent(relativePath: string): {
  readonly directory: string;
  readonly name: string;
} {
  const separator = relativePath.lastIndexOf("/");
  return separator < 0
    ? { directory: "", name: relativePath }
    : {
        directory: relativePath.slice(0, separator),
        name: relativePath.slice(separator + 1),
      };
}

/**
 * What following or copying a link in one document does. Opens supersede each other: an answer
 * that arrives after a newer open, or after the document has closed, does nothing.
 */
export function useMarkdownFileLinks(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** The document holding the links. */
  readonly documentPath: string;
  readonly onOpenFile: (path: string) => void;
}) {
  const { environmentId, cwd, documentPath, onOpenFile } = input;
  const m = useMessages();
  const listDirectory = useAtomCommand(projectEnvironment.listDirectory, {
    reportDefect: false,
    reportFailure: false,
  });
  const resolveFileLink = useAtomQueryRunner(environmentFileLinkResolution, {
    reportFailure: false,
    refresh: true,
  });
  const mountedRef = useRef(true);
  const linkOpenRequestRef = useRef(0);
  const linkFeedbackToastRef = useRef<ReturnType<typeof anchoredToastManager.add> | null>(null);

  const dismissLinkFeedback = useStableCallback(() => {
    if (linkFeedbackToastRef.current === null) return;
    anchoredToastManager.close(linkFeedbackToastRef.current);
    linkFeedbackToastRef.current = null;
  });
  const beginLinkOpen = useStableCallback(() => {
    dismissLinkFeedback();
    linkOpenRequestRef.current += 1;
    return linkOpenRequestRef.current;
  });
  const showLinkFeedback = useStableCallback((anchor: HTMLElement, title: string) => {
    if (!mountedRef.current || !anchor.isConnected) return;
    dismissLinkFeedback();
    linkFeedbackToastRef.current = anchoredToastManager.add({
      data: { tooltipStyle: true },
      positionerProps: { anchor, side: "top" },
      timeout: LINK_FEEDBACK_TIMEOUT_MS,
      title,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks component liveness in a ref and dismisses the link feedback toast on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      linkOpenRequestRef.current += 1;
      dismissLinkFeedback();
    };
  }, [dismissLinkFeedback]);

  // Bind link resolution to the click: discard answers after a newer click, editor unmount, or
  // anchor detach. A stalled environment must degrade like an unavailable one; only unique
  // missing-path matches may redirect opening.
  const resolveAndOpenLink = async (link: {
    readonly request: number;
    readonly anchor: HTMLElement;
    /** The link as the environment is asked about it. */
    readonly askedPath: string;
    /** Where the client itself places the link. */
    readonly clientPath: string;
    /** A complete listing already showed that nothing is at the link's location. */
    readonly knownMissing: boolean;
  }) => {
    const { anchor, askedPath, clientPath, request } = link;
    const resolveInput = chatFileLinkResolveInput({
      linkPath: askedPath,
      workspaceRoot: cwd,
      changedPaths: [],
    });
    const resolution =
      resolveInput === null
        ? null
        : await settleWithin(
            resolveFileLink({ environmentId, input: resolveInput }).then((answer) =>
              answer._tag === "Success" ? answer.value : null,
            ),
            FILE_LINK_RESOLVE_WAIT_MS,
            null,
          );
    if (!mountedRef.current || request !== linkOpenRequestRef.current || !anchor.isConnected) {
      return;
    }
    const location = linkOpenLocation({
      resolution,
      askedPath,
      clientPath,
      workspaceRoot: cwd,
    });
    switch (resolution?._tag) {
      case "recovered":
        onOpenFile(resolution.path);
        return;
      case "literal":
      case "tie":
        onOpenFile(location);
        return;
      case "none":
      case "incomplete":
        showLinkFeedback(anchor, m(msg("Linked file isn't available.")));
        return;
      case undefined:
        showLinkFeedback(
          anchor,
          link.knownMissing
            ? m(msg("Linked file isn't available."))
            : m(msg("Couldn't check this link.")),
        );
    }
  };
  const listEntry = async (relativePath: string) => {
    const { directory, name } = workspacePathParent(relativePath);
    const result = await listDirectory({
      environmentId,
      input: { cwd, relativeDirectory: directory, view: "with-internals" },
    });
    const entry =
      result._tag === "Failure"
        ? undefined
        : result.value.entries.find(
            (candidate) => candidate.name === name && candidate.relativePath === relativePath,
          );
    return { result, entry };
  };
  const openIfListed = async (relativePath: string): Promise<boolean> => {
    const request = beginLinkOpen();
    const { result, entry } = await listEntry(relativePath);
    if (!mountedRef.current || request !== linkOpenRequestRef.current) return true;
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    if (entry === undefined || entry.kind === "directory") return false;
    onOpenFile(relativePath);
    return true;
  };
  const openWorkspaceFile = async (relativePath: string, anchor: HTMLElement) => {
    const request = beginLinkOpen();
    const { result, entry } = await listEntry(relativePath);
    if (!mountedRef.current || request !== linkOpenRequestRef.current || !anchor.isConnected) {
      return;
    }
    if (entry) {
      if (entry.kind === "directory")
        showLinkFeedback(anchor, m(msg("Linked file isn't available.")));
      else onOpenFile(relativePath);
      return;
    }
    // Nothing was listed at the link's location, or its folder could not be
    // listed at all, which is what a link into a moved folder looks like.
    await resolveAndOpenLink({
      request,
      anchor,
      // A resolved workspace location, never an authored home-relative link.
      askedPath: workspaceLocatorAskPath(relativePath, cwd),
      clientPath: relativePath,
      knownMissing: result._tag === "Success" && result.value.complete,
    });
  };
  const openHomeRelativeFile = (homeRelativePath: string, anchor: HTMLElement) =>
    resolveAndOpenLink({
      request: beginLinkOpen(),
      anchor,
      askedPath: homeRelativePath,
      clientPath: clientPlacedLinkPath(homeRelativePath, cwd),
      knownMissing: false,
    });
  const onOpenLink = (target: string, anchor: HTMLElement) => {
    if (/^(?:https?:|mailto:)/iu.test(target)) {
      beginLinkOpen();
      void readLocalApi()
        ?.shell.openExternal(target)
        .catch((error: unknown) => {
          toastManager.add({
            type: "error",
            title: m(msg("Unable to open link")),
            description:
              error instanceof Error ? error.message : m(msg("The link could not open.")),
          });
        });
      return;
    }
    if (target.startsWith("#")) {
      beginLinkOpen();
      showLinkFeedback(anchor, m(msg("Linked section wasn't found.")));
      return;
    }
    if (isHomeRelativeLink(target)) {
      // Only the machine that owns the files knows its home folder. The
      // destination is a URL: its fragment is not part of the file's name,
      // and its escapes are decoded like any other link's.
      const homeRelativePath = decodedLinkPath(target);
      if (homeRelativePath === null) {
        beginLinkOpen();
        showLinkFeedback(anchor, m(msg("This link isn't available.")));
        return;
      }
      return openHomeRelativeFile(homeRelativePath, anchor);
    }
    const path = isHostPath(documentPath) ? null : resolveMarkdownUrlPath(documentPath, target);
    if (!path) {
      beginLinkOpen();
      const hostPath = resolveMarkdownHostLinkPath(documentPath, cwd, target);
      if (hostPath) {
        // An absolute spelling of a workspace file stays an editable workspace file.
        const workspacePath = workspaceRelativeFilePath(hostPath, cwd);
        if (workspacePath !== null) {
          return openWorkspaceFile(workspacePath, anchor);
        }
        onOpenFile(hostPath);
        return;
      }
      showLinkFeedback(anchor, m(msg("This link isn't available.")));
      return;
    }
    return openWorkspaceFile(path.relativePath, anchor);
  };
  const onOpenWikiLink = (target: string, anchor: HTMLElement) => {
    const path = resolveWikiLinkPath(documentPath, target);
    if (!path) {
      beginLinkOpen();
      showLinkFeedback(anchor, m(msg("This link isn't available.")));
      return;
    }
    void openWorkspaceFile(path, anchor);
  };
  const resolveLinkFullPath = (kind: ScientMarkdownLinkKind, target: string): string | null => {
    if (isHostPath(documentPath) && kind !== "wiki-link")
      return target.startsWith("#")
        ? documentPath
        : resolveMarkdownHostLinkPath(documentPath, cwd, target);
    const relativePath =
      kind === "wiki-link"
        ? resolveWikiLinkPath(documentPath, target)
        : target.startsWith("#")
          ? documentPath
          : resolveMarkdownUrlPath(documentPath, target)?.relativePath;
    return relativePath ? resolvePathLinkTarget(relativePath, cwd) : null;
  };
  const onCopyLink = (request: ScientMarkdownLinkCopyRequest, anchor: HTMLElement) => {
    const requestId = beginLinkOpen();
    const fullPath = request.format === "full-path";
    void writeTextToClipboard(
      request.value,
      namedClipboardTarget(fullPath ? "full path" : "link"),
    ).then(
      (copied) => {
        if (requestId !== linkOpenRequestRef.current) return;
        if (copied)
          showLinkFeedback(anchor, fullPath ? m(msg("Full path copied.")) : m(msg("Link copied.")));
      },
      () => {
        if (requestId !== linkOpenRequestRef.current) return;
        showLinkFeedback(
          anchor,
          fullPath ? m(msg("Couldn't copy the full path.")) : m(msg("Couldn't copy the link.")),
        );
      },
    );
  };
  return {
    onOpenLink,
    onOpenWikiLink,
    resolveLinkFullPath,
    onCopyLink,
    /** Drops an open still waiting for its answer. */
    supersedePendingOpen: (): void => {
      beginLinkOpen();
    },
    /** Opens a workspace file, or answers false when the listing no longer has it. */
    openIfListed,
  };
}
