import { useStableCallback } from "~/hooks/useStableCallback";
import { useLayoutEffect } from "react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { FileCitation } from "@t3tools/contracts";
import type { MarkdownCiteHandler } from "./markdownCitation";
import { isHostPath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { namedClipboardTarget, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useEffect, useRef, useState } from "react";
import { msg, T, useGT, useMessages } from "gt-react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import {
  refreshProjectEntriesQuery,
  useProjectEntriesQuery,
} from "~/components/files/projectFilesQueryState";
import { anchoredToastManager, toastManager } from "~/components/ui/toast";
import { readLocalApi } from "~/localApi";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { assetEnvironment } from "~/state/assets";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useMediaActionUrl } from "~/components/media/MediaActions";
import { copyStaticImage, downloadStaticImage } from "~/components/preview/staticImageActions";
import type { ScientImageAction } from "~/scient/images/ScientImageControls";

import { MarkdownPdfExportMenuItems } from "../documentExport/MarkdownPdfExportMenuItems";
import { savedMarkdownRevision } from "../documentExport/markdownSavedRevision";
import { WordFileExportDialog } from "../wordExport/WordFileExportDialog";
import { ReferenceCheckDialog } from "../references/ReferenceCheckDialog";
import { DockCommandItem } from "../writing/dockChrome";
import { ScientMarkdownDocument } from "./ScientMarkdownDocument";
import { MarkdownCitationActions } from "./MarkdownCitationActions";
import { ScientMarkdownEditorView, type ScientMarkdownEditorViewOptions } from "./prosemirror/view";
import { useFinalUnmount } from "./useFinalUnmount";
import { ScientMarkdownWorkspaceSurface } from "./ScientMarkdownWorkspaceSurface";
import type { ScientMarkdownLinkCopyRequest, ScientMarkdownLinkKind } from "./linkContextMenu";
import { isScientMarkdownDocumentPath } from "./markdownDocumentPaths";
import type { MarkdownViewBinding } from "./host/MarkdownPairedViews";
import { offerLostImage } from "./host/lostImageToast";
import { resolveMarkdownImageSource } from "./markdownImageSource";
import { uploadMarkdownImage } from "./assets/client";
import {
  documentIdentity,
  type MarkdownPersistenceLease,
} from "./persistence/markdownPersistenceRegistry";
import {
  markdownWikiTargetForPath,
  resolveMarkdownHostLinkPath,
  resolveMarkdownUrlPath,
  resolveWikiLinkPath,
} from "./workspacePaths";
import {
  EMPTY_WIKI_LINK_RECENT_PATHS,
  promoteRecentWikiLinkPath,
  sanitizeRecentWikiLinkPaths,
  WikiLinkRecentPaths,
  wikiLinkRecentsStorageKey,
} from "./wikiLinkPicker";
import {
  chatFileLinkResolveInput,
  clientPlacedLinkPath,
  isHomeRelativeLink,
  linkOpenLocation,
  settleWithin,
  workspaceLocatorAskPath,
} from "~/scient/fileOpening/chatFileLinkResolution";
import { environmentFileLinkResolution } from "~/scient/fileOpening/environmentFileState";
import { useLibraryVersionStore } from "~/scient/sources/librarySourceRequest";
import { openCitation as openLibraryCitation } from "~/scient/sources/citationNavigation";
import { useLibraryCitations } from "~/scient/sources/useLibraryCitations";
import { pandocCitationItems } from "@scientfactory/scient-sources";
import type { ScientMarkdownCitationOpenRequest } from "./prosemirror/citationOpenRequest";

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

type Snapshot = { readonly contents: string; readonly revision: string };
export type ScientMarkdownFileSurfaceProps = (
  | {
      readonly persistence: MarkdownPersistenceLease;
      /** Set when Rendered is paired with Source for this document. */
      readonly viewBinding?: MarkdownViewBinding;
    }
  | { readonly persistence: null; readonly readOnlyFile: Snapshot }
) & {
  readonly onCite?: MarkdownCiteHandler;
  readonly citationReveal?: FileCitation | undefined;
  readonly citationRevealId?: number;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadRef: ScopedThreadRef;
  readonly resolvedTheme: "light" | "dark";
  readonly onOpenFile: (relativePath: string) => void;
  readonly onOpenFileSource?: (relativePath: string, line?: number) => void;
};

export function ScientMarkdownFileSurface(props: ScientMarkdownFileSurfaceProps) {
  const gt = useGT();
  const m = useMessages();
  // The read-only editor outlives renders; it reads the current resolver when it draws a label.
  const readMessages = useStableCallback(() => m);
  const [wordExportOpen, setWordExportOpen] = useState(false);
  const [referenceCheckOpen, setReferenceCheckOpen] = useState(false);
  const onOpenFile = props.onOpenFile;
  const listDirectory = useAtomCommand(projectEnvironment.listDirectory, {
    reportDefect: false,
    reportFailure: false,
  });
  const resolveFileLink = useAtomQueryRunner(environmentFileLinkResolution, {
    reportFailure: false,
    refresh: true,
  });
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    // New sources and explicit viewing/refresh requests renew expired display access.
    refresh: true,
  });
  const resolveImageActionUrl = useMediaActionUrl();
  const httpBaseUrl = useEnvironmentHttpBaseUrl(props.environmentId);
  const entriesQuery = useProjectEntriesQuery(props.environmentId, props.cwd);
  const workspaceResourceIndexKey = JSON.stringify([
    httpBaseUrl,
    entriesQuery.data?.truncated ?? true,
    ...(entriesQuery.data?.entries ?? []).map((entry) => [entry.kind, entry.path]),
  ]);
  const allMarkdownPaths = (entriesQuery.data?.entries ?? [])
    .filter((entry) => entry.kind === "file" && isScientMarkdownDocumentPath(entry.path))
    .map((entry) => entry.path);
  const markdownPaths = allMarkdownPaths.filter((path) => path !== props.relativePath);
  const markdownPathSet = new Set(allMarkdownPaths);
  const wikiLinkCandidates = markdownPaths.flatMap((path) => {
    const target = markdownWikiTargetForPath(props.relativePath, path);
    return target === null ? [] : [{ path, target }];
  });
  const wikiLinkCandidatePathSet = new Set(wikiLinkCandidates.map((candidate) => candidate.path));
  const wikiLinkStorageKey = wikiLinkRecentsStorageKey(String(props.environmentId), props.cwd);
  const [storedRecentWikiLinkPaths, setStoredRecentWikiLinkPaths] = useLocalStorage(
    wikiLinkStorageKey,
    EMPTY_WIKI_LINK_RECENT_PATHS,
    WikiLinkRecentPaths,
  );
  const recentWikiLinkPaths = sanitizeRecentWikiLinkPaths(storedRecentWikiLinkPaths).filter(
    (path) => wikiLinkCandidatePathSet.has(path),
  );
  const libraryVersion = useLibraryVersionStore((state) => state.byRoot[props.cwd] ?? "");
  const libraryCitations = useLibraryCitations({
    environmentId: props.environmentId,
    root: props.cwd,
    refresh: libraryVersion,
  });
  const openCitation = useStableCallback(
    (request: ScientMarkdownCitationOpenRequest) =>
      libraryCitations !== null &&
      openLibraryCitation({
        environmentId: props.environmentId,
        threadRef: props.threadRef,
        root: props.cwd,
        documentPath: props.relativePath,
        candidates: libraryCitations,
        items: pandocCitationItems(request.source),
        quote: request.quote,
        at: request.at,
      }),
  );
  const markdownPathSetRef = useRef<ReadonlySet<string>>(markdownPathSet);
  const entriesTruncatedRef = useRef(entriesQuery.data?.truncated ?? true);
  const mountedRef = useRef(true);
  const linkOpenRequestRef = useRef(0);
  const linkFeedbackToastRef = useRef<ReturnType<typeof anchoredToastManager.add> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the markdown path set for link-resolution callbacks to read
  useLayoutEffect(() => {
    markdownPathSetRef.current = markdownPathSet;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring whether directory entries are truncated for link-resolution callbacks to read
  useLayoutEffect(() => {
    entriesTruncatedRef.current = entriesQuery.data?.truncated ?? true;
  });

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
  const wikiLinkTargetExists = (target: string): boolean | null => {
    const resolved = resolveWikiLinkPath(props.relativePath, target);
    if (resolved === null) return false;
    if (markdownPathSetRef.current.has(resolved)) return true;
    return entriesTruncatedRef.current ? null : false;
  };
  const resolveImageSource = async (authoredSource: string): Promise<string | null> => {
    const source = resolveMarkdownImageSource(authoredSource, {
      cwd: props.cwd,
      documentPath: props.relativePath,
      threadRef: props.threadRef,
    });
    if (!source) return null;
    if (source.kind === "direct") return source.url;
    if (!httpBaseUrl) return null;
    const result = await createAssetUrl({
      environmentId: props.environmentId,
      input: { resource: source.resource },
    });
    if (result._tag === "Failure") return null;
    const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
    return url === null ? null : `${url}${source.suffix}`;
  };
  const uploadImage = async (file: File) => {
    const result = await uploadMarkdownImage(props.environmentId, {
      cwd: props.cwd,
      documentRelativePath: props.relativePath,
      file,
    });
    refreshProjectEntriesQuery(props.environmentId, props.cwd);
    return {
      src: result.markdownSource,
      alt: file.name.replace(/\.[^.]+$/u, ""),
    };
  };
  // Bind link resolution to the click: discard answers after a newer click, editor unmount, or
  // anchor detach. A stalled environment must degrade like an unavailable one; only unique
  // missing-path matches may redirect opening.
  const resolveAndOpenLink = async (input: {
    readonly request: number;
    readonly anchor: HTMLElement;
    /** The link as the environment is asked about it. */
    readonly askedPath: string;
    /** Where the client itself places the link. */
    readonly clientPath: string;
    /** A complete listing already showed that nothing is at the link's location. */
    readonly knownMissing: boolean;
  }) => {
    const { anchor, askedPath, clientPath, request } = input;
    const resolveInput = chatFileLinkResolveInput({
      linkPath: askedPath,
      workspaceRoot: props.cwd,
      changedPaths: [],
    });
    const resolution =
      resolveInput === null
        ? null
        : await settleWithin(
            resolveFileLink({ environmentId: props.environmentId, input: resolveInput }).then(
              (answer) => (answer._tag === "Success" ? answer.value : null),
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
      workspaceRoot: props.cwd,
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
          input.knownMissing
            ? m(msg("Linked file isn't available."))
            : m(msg("Couldn't check this link.")),
        );
    }
  };
  const openWorkspaceFile = async (relativePath: string, anchor: HTMLElement) => {
    const request = beginLinkOpen();
    const { directory, name } = workspacePathParent(relativePath);
    const result = await listDirectory({
      environmentId: props.environmentId,
      input: {
        cwd: props.cwd,
        relativeDirectory: directory,
        view: "with-internals",
      },
    });
    if (!mountedRef.current || request !== linkOpenRequestRef.current || !anchor.isConnected) {
      return;
    }
    const entry =
      result._tag === "Failure"
        ? undefined
        : result.value.entries.find(
            (candidate) => candidate.name === name && candidate.relativePath === relativePath,
          );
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
      askedPath: workspaceLocatorAskPath(relativePath, props.cwd),
      clientPath: relativePath,
      knownMissing: result._tag === "Success" && result.value.complete,
    });
  };
  const openHomeRelativeFile = (homeRelativePath: string, anchor: HTMLElement) =>
    resolveAndOpenLink({
      request: beginLinkOpen(),
      anchor,
      askedPath: homeRelativePath,
      clientPath: clientPlacedLinkPath(homeRelativePath, props.cwd),
      knownMissing: false,
    });
  const handleOpenLink = (target: string, anchor: HTMLElement) => {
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
    const path = isHostPath(props.relativePath)
      ? null
      : resolveMarkdownUrlPath(props.relativePath, target);
    if (!path) {
      beginLinkOpen();
      const hostPath = resolveMarkdownHostLinkPath(props.relativePath, props.cwd, target);
      if (hostPath) {
        // An absolute spelling of a workspace file stays an editable workspace file.
        const workspacePath = workspaceRelativeFilePath(hostPath, props.cwd);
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
  const handleOpenWikiLink = (target: string, anchor: HTMLElement) => {
    const path = resolveWikiLinkPath(props.relativePath, target);
    if (!path) {
      beginLinkOpen();
      showLinkFeedback(anchor, m(msg("This link isn't available.")));
      return;
    }
    void openWorkspaceFile(path, anchor);
  };
  const resolveLinkFullPath = (kind: ScientMarkdownLinkKind, target: string): string | null => {
    if (isHostPath(props.relativePath) && kind !== "wiki-link")
      return target.startsWith("#")
        ? props.relativePath
        : resolveMarkdownHostLinkPath(props.relativePath, props.cwd, target);
    const relativePath =
      kind === "wiki-link"
        ? resolveWikiLinkPath(props.relativePath, target)
        : target.startsWith("#")
          ? props.relativePath
          : resolveMarkdownUrlPath(props.relativePath, target)?.relativePath;
    return relativePath ? resolvePathLinkTarget(relativePath, props.cwd) : null;
  };
  const handleCopyLink = (request: ScientMarkdownLinkCopyRequest, anchor: HTMLElement) => {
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
  const imageOptions = {
    resolveImageActions: (authoredSource: string): readonly ScientImageAction[] => {
      const source = resolveMarkdownImageSource(authoredSource, {
        cwd: props.cwd,
        documentPath: props.relativePath,
        threadRef: props.threadRef,
      });
      const copyText = async (value: string) => {
        if (!(await writeTextToClipboard(value, namedClipboardTarget("image source")))) {
          throw new Error(m(msg("The image source could not be copied.")));
        }
      };
      const actions: ScientImageAction[] = [
        {
          id: "copy-source",
          label: m(msg("Copy image source")),
          run: () => copyText(authoredSource),
        },
      ];
      if (!source) return actions;
      const location =
        source.kind === "direct"
          ? { src: source.url }
          : {
              src: null,
              asset: { environmentId: props.environmentId, resource: source.resource },
            };
      actions.unshift(
        {
          id: "copy-image",
          label: m(msg("Copy image")),
          run: () => copyStaticImage(resolveImageActionUrl(location)),
        },
        {
          id: "download",
          label: m(msg("Download original")),
          run: async () =>
            downloadStaticImage(await resolveImageActionUrl(location), source.fileName),
        },
      );
      if (source.kind === "workspace") {
        actions.push(
          {
            id: "copy-relative-path",
            label: m(msg("Copy relative path")),
            run: () => copyText(source.relativePath),
          },
          {
            id: "copy-full-path",
            label: m(msg("Copy full path")),
            run: () => copyText(source.absolutePath),
          },
          {
            id: "open-file",
            label: m(msg("Open image file")),
            closeViewer: true,
            run: async () => {
              const request = beginLinkOpen();
              // Resolve availability before switching files, matching ordinary workspace links.
              const { directory, name } = workspacePathParent(source.relativePath);
              const result = await listDirectory({
                environmentId: props.environmentId,
                input: { cwd: props.cwd, relativeDirectory: directory, view: "with-internals" },
              });
              if (!mountedRef.current || request !== linkOpenRequestRef.current) return;
              if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              if (
                !result.value.entries.some(
                  (entry) =>
                    entry.name === name &&
                    entry.relativePath === source.relativePath &&
                    entry.kind !== "directory",
                )
              ) {
                throw new Error(m(msg("The image file is no longer available.")));
              }
              onOpenFile(source.relativePath);
            },
          },
        );
      }
      return actions;
    },
    onImageError: (error: unknown) => {
      toastManager.add({
        type: "error",
        title: m(msg("Image action failed")),
        description:
          error instanceof Error ? error.message : m(msg("The image action could not finish.")),
      });
    },
  };
  if (props.persistence === null) {
    return (
      <ReadOnlyMarkdown
        file={props}
        options={{
          messages: readMessages,
          source: props.readOnlyFile.contents,
          revision: props.readOnlyFile.revision,
          mode: "read",
          ariaLabel: gt`${{ path: props.relativePath }} Markdown document`,
          onOpenLink: handleOpenLink,
          onOpenWikiLink: handleOpenWikiLink,
          resolveLinkFullPath,
          onCopyLink: handleCopyLink,
          resolveImageSource,
          imageOptions,
          onOpenCitation: openCitation,
          resolveTheme: () => props.resolvedTheme,
        }}
      />
    );
  }
  const external = isHostPath(props.relativePath);
  return (
    <>
      <ScientMarkdownWorkspaceSurface
        // The open document, not its path: an in-place rename keeps this editor.
        key={documentIdentity(props.persistence)}
        persistence={props.persistence}
        {...(props.viewBinding ? { viewBinding: props.viewBinding } : {})}
        citationSource={{ ...props.threadRef, cwd: props.cwd, path: props.relativePath }}
        {...(props.onCite ? { onCite: props.onCite } : {})}
        citationReveal={props.citationReveal}
        citationRevealId={props.citationRevealId}
        ariaLabel={gt`${{ path: props.relativePath }} Markdown document`}
        resolvedTheme={props.resolvedTheme}
        workspaceResourceIndexKey={workspaceResourceIndexKey}
        onLocalHeadingOpened={() => {
          beginLinkOpen();
        }}
        onOpenWikiLink={handleOpenWikiLink}
        resolveLinkFullPath={resolveLinkFullPath}
        onCopyLink={handleCopyLink}
        wikiLinkTargetExists={wikiLinkTargetExists}
        {...(libraryCitations ? { libraryCitations } : {})}
        onOpenCitation={openCitation}
        wikiLinkCandidates={wikiLinkCandidates}
        recentWikiLinkPaths={recentWikiLinkPaths}
        onWikiLinkSelected={(path) => {
          setStoredRecentWikiLinkPaths((current) =>
            promoteRecentWikiLinkPath(
              sanitizeRecentWikiLinkPaths(current).filter((candidatePath) =>
                wikiLinkCandidatePathSet.has(candidatePath),
              ),
              path,
            ),
          );
        }}
        onOpenLink={handleOpenLink}
        resolveImageSource={resolveImageSource}
        imageOptions={imageOptions}
        {...(props.onOpenFileSource
          ? {
              onOpenSourceLine: (line: number) =>
                props.onOpenFileSource?.(props.relativePath, line),
            }
          : {})}
        documentActions={
          !external && (
            <>
              <MarkdownPdfExportMenuItems
                environmentId={props.environmentId}
                cwd={props.cwd}
                relativePath={props.relativePath}
                threadRef={props.threadRef}
                persistence={props.persistence}
                onWordExport={() => setWordExportOpen(true)}
              />
              <DockCommandItem onClick={() => setReferenceCheckOpen(true)}>
                <T>Check references</T>
              </DockCommandItem>
            </>
          )
        }
        {...(external ? {} : { uploadImage })}
        onImageUploadFailure={(error, placement) => {
          if (placement) {
            offerLostImage(placement, m);
            return;
          }
          toastManager.add({
            type: "error",
            title: m(msg("Unable to add image")),
            description:
              error instanceof Error ? error.message : m(msg("The image upload failed.")),
          });
        }}
      />
      {wordExportOpen ? (
        <WordFileExportDialog
          environmentId={props.environmentId}
          cwd={props.cwd}
          relativePath={props.relativePath}
          savedRevision={() => savedMarkdownRevision(props.persistence)}
          onClose={() => setWordExportOpen(false)}
        />
      ) : null}
      {referenceCheckOpen ? (
        <ReferenceCheckDialog
          environmentId={props.environmentId}
          root={props.cwd}
          initialTarget={{ kind: "file", path: props.relativePath }}
          {...(props.onOpenFileSource
            ? {
                onOpenFile: (path: string, line: number) => {
                  setReferenceCheckOpen(false);
                  props.onOpenFileSource?.(path, line);
                },
              }
            : {})}
          onClose={() => setReferenceCheckOpen(false)}
        />
      ) : null}
    </>
  );
}

// A read-only document uses the same selection mapping without opening a save session.
function ReadOnlyMarkdown({
  file,
  options,
}: {
  file: ScientMarkdownFileSurfaceProps;
  options: ScientMarkdownEditorViewOptions;
}) {
  const [controller] = useState(() => new ScientMarkdownEditorView(options));
  useFinalUnmount(() => controller.destroy());
  return (
    <div className="scient-markdown-workspace">
      <div className="scient-markdown-rich-pane">
        <ScientMarkdownDocument mode="read" controller={controller} />
        <MarkdownCitationActions
          controller={controller}
          source={{ ...file.threadRef, cwd: file.cwd, path: file.relativePath }}
          onCite={file.onCite}
          reveal={file.citationReveal}
          revealId={file.citationRevealId}
        />
      </div>
    </div>
  );
}
