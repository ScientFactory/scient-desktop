import { useStableCallback } from "~/hooks/useStableCallback";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { FileCitation } from "@t3tools/contracts";
import type { MarkdownCiteHandler } from "./markdownCitation";
import { isHostPath } from "@t3tools/shared/path";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useLayoutEffect, useRef, useState } from "react";
import { T, useGT, useMessages } from "gt-react";

import { useProjectEntriesQuery } from "~/components/files/projectFilesQueryState";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";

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
import { isScientMarkdownDocumentPath } from "./markdownDocumentPaths";
import type { MarkdownViewBinding } from "./host/MarkdownPairedViews";
import {
  documentIdentity,
  type MarkdownPersistenceLease,
} from "./persistence/markdownPersistenceRegistry";
import { useMarkdownFileImages } from "./useMarkdownFileImages";
import { useMarkdownFileLinks } from "./useMarkdownFileLinks";
import { markdownWikiTargetForPath, resolveWikiLinkPath } from "./workspacePaths";
import {
  EMPTY_WIKI_LINK_RECENT_PATHS,
  promoteRecentWikiLinkPath,
  sanitizeRecentWikiLinkPaths,
  WikiLinkRecentPaths,
  wikiLinkRecentsStorageKey,
} from "./wikiLinkPicker";
import { useLibraryVersionStore } from "~/scient/sources/librarySourceRequest";
import { openCitation as openLibraryCitation } from "~/scient/sources/citationNavigation";
import { useLibraryCitations } from "~/scient/sources/useLibraryCitations";
import { pandocCitationItems } from "@scientfactory/scient-sources";
import type { ScientMarkdownCitationOpenRequest } from "./prosemirror/citationOpenRequest";

type Snapshot = { readonly contents: string; readonly revision: string };
export type ScientMarkdownFileSurfaceProps = (
  | {
      readonly persistence: MarkdownPersistenceLease;
      readonly viewBinding: MarkdownViewBinding;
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
  const { supersedePendingOpen, openIfListed, ...links } = useMarkdownFileLinks({
    environmentId: props.environmentId,
    cwd: props.cwd,
    documentPath: props.relativePath,
    onOpenFile: props.onOpenFile,
  });
  const { uploadImage, onImageUploadFailure, ...images } = useMarkdownFileImages({
    environmentId: props.environmentId,
    cwd: props.cwd,
    documentPath: props.relativePath,
    threadRef: props.threadRef,
    openIfListed,
  });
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the markdown path set for link-resolution callbacks to read
  useLayoutEffect(() => {
    markdownPathSetRef.current = markdownPathSet;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring whether directory entries are truncated for link-resolution callbacks to read
  useLayoutEffect(() => {
    entriesTruncatedRef.current = entriesQuery.data?.truncated ?? true;
  });

  const wikiLinkTargetExists = (target: string): boolean | null => {
    const resolved = resolveWikiLinkPath(props.relativePath, target);
    if (resolved === null) return false;
    if (markdownPathSetRef.current.has(resolved)) return true;
    return entriesTruncatedRef.current ? null : false;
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
          ...links,
          ...images,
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
        viewBinding={props.viewBinding}
        citationSource={{ ...props.threadRef, cwd: props.cwd, path: props.relativePath }}
        {...(props.onCite ? { onCite: props.onCite } : {})}
        citationReveal={props.citationReveal}
        citationRevealId={props.citationRevealId}
        ariaLabel={gt`${{ path: props.relativePath }} Markdown document`}
        resolvedTheme={props.resolvedTheme}
        workspaceResourceIndexKey={workspaceResourceIndexKey}
        {...links}
        onLocalHeadingOpened={supersedePendingOpen}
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
        {...images}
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
        onImageUploadFailure={onImageUploadFailure}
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
