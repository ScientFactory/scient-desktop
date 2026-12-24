import { useStableCallback } from "~/hooks/useStableCallback";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FileCitation } from "@t3tools/contracts/fileCitations";
import type { MarkdownCiteHandler } from "./markdownCitation";
import { isHostPath } from "@t3tools/shared/path";
import { useState } from "react";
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
import type { MarkdownViewBinding } from "./host/MarkdownPairedViews";
import {
  documentIdentity,
  type MarkdownPersistenceLease,
} from "./persistence/markdownPersistenceRegistry";
import { useMarkdownFileImages } from "./useMarkdownFileImages";
import { useMarkdownFileLinks } from "./useMarkdownFileLinks";
import { useWikiLinkTargets } from "./useWikiLinkTargets";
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
  const wikiLinks = useWikiLinkTargets({
    environmentId: props.environmentId,
    cwd: props.cwd,
    documentPath: props.relativePath,
    listing: entriesQuery.data,
  });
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
        {...wikiLinks}
        {...(libraryCitations ? { libraryCitations } : {})}
        onOpenCitation={openCitation}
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
