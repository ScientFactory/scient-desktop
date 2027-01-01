import type { EditorId } from "@t3tools/contracts/editor";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { lazy, Suspense, type ReactNode } from "react";

import type { OpenFileOptions } from "~/rightPanelStore";

import type { ScientRightPanelSurface } from "./surfaces";

const RecordingPanel = lazy(() => import("../recordings/RecordingPanel"));
const RecordingsPage = lazy(() =>
  import("../recordings/RecordingsPage").then((module) => ({ default: module.RecordingsPage })),
);
const ScientSourcesPanel = lazy(() =>
  import("../sources/ScientSourcesPanel").then((module) => ({
    default: module.ScientSourcesPanel,
  })),
);
const SourcePdfPreview = lazy(() =>
  import("../sources/SourcePdfPreview").then((module) => ({
    default: module.SourcePdfPreview,
  })),
);
const ScientArtifactPreview = lazy(() =>
  import("../artifacts/ScientArtifactPreview").then((module) => ({
    default: module.ScientArtifactPreview,
  })),
);
const GeneratedPdfPreview = lazy(() =>
  import("../pdf/GeneratedPdfPreview").then((module) => ({
    default: module.GeneratedPdfPreview,
  })),
);
const EnvironmentFilePreview = lazy(() => import("../fileOpening/EnvironmentFilePreview"));
const ScientSkillDocumentPreview = lazy(() =>
  import("../skills/ScientSkillDocumentPreview").then((module) => ({
    default: module.ScientSkillDocumentPreview,
  })),
);
const OverleafReviewPanel = lazy(() =>
  import("../overleaf/OverleafReviewPanel").then((module) => ({
    default: module.OverleafReviewPanel,
  })),
);
const ComputeProjectHistory = lazy(() =>
  import("../compute/ComputeProjectHistory").then((module) => ({
    default: module.ComputeProjectHistory,
  })),
);
const ComputePanel = lazy(() =>
  import("../compute/ComputePanel").then((module) => ({
    default: module.ComputePanel,
  })),
);

export interface ScientRightPanelContentProps {
  readonly onRevealRecordingComposer: () => void;
  readonly surface: ScientRightPanelSurface;
  readonly activeThreadRef: ScopedThreadRef;
  readonly activeThread: { readonly environmentId: EnvironmentId } | null | undefined;
  readonly activeProject: { readonly title: string } | null | undefined;
  /** No project is open: the thread runs in the scratch folder. */
  readonly activeProjectIsScratch?: boolean;
  readonly activeWorkspaceRoot: string | undefined;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly openFileSourceSurface: (path: string, line?: number, options?: OpenFileOptions) => void;
  readonly closeRightPanelSurface: (surface: ScientRightPanelSurface) => void;
  readonly openScientSourcePdf: (input: {
    readonly sourceId: string;
    readonly attachmentId: string;
    readonly fileName: string;
  }) => void;
}

/**
 * The right-panel content for a Scient-owned surface, or nothing when the
 * surface cannot be shown yet.
 */
export function ScientRightPanelContent(input: ScientRightPanelContentProps): ReactNode {
  const {
    surface: renderedRightPanelSurface,
    activeThreadRef,
    activeThread,
    activeProject,
    activeWorkspaceRoot,
    availableEditors,
    keybindings,
    closeRightPanelSurface,
    openScientSourcePdf,
  } = input;
  if (renderedRightPanelSurface.module === "recording") {
    return (
      <Suspense fallback={null}>
        <RecordingPanel
          key={renderedRightPanelSurface.id}
          surface={renderedRightPanelSurface}
          threadRef={activeThreadRef}
          onRevealComposer={input.onRevealRecordingComposer}
          onClose={() => closeRightPanelSurface(renderedRightPanelSurface)}
        />
      </Suspense>
    );
  }
  if (renderedRightPanelSurface.module === "recordings") {
    return (
      <Suspense fallback={null}>
        <RecordingsPage
          key={renderedRightPanelSurface.projectId ?? "all"}
          {...(renderedRightPanelSurface.projectId
            ? { lockedProject: renderedRightPanelSurface.projectId }
            : {})}
        />
      </Suspense>
    );
  }

  if (
    renderedRightPanelSurface?.kind === "scient" &&
    renderedRightPanelSurface.module === "overleaf-review"
  ) {
    return (
      <Suspense fallback={null}>
        <OverleafReviewPanel
          key={renderedRightPanelSurface.id}
          environmentId={activeThreadRef.environmentId}
          cwd={renderedRightPanelSurface.cwd}
          connectionId={renderedRightPanelSurface.connectionId}
          threadRef={activeThreadRef}
          onOpenFile={(relativePath) => input.openFileSourceSurface(relativePath)}
        />
      </Suspense>
    );
  }
  return renderedRightPanelSurface?.kind === "scient" &&
    renderedRightPanelSurface.module === "compute" &&
    activeThreadRef ? (
    <Suspense fallback={null}>
      {renderedRightPanelSurface.contextId === undefined ? (
        <ComputeProjectHistory
          key={`${activeThreadRef.environmentId}:${activeThreadRef.threadId}:${renderedRightPanelSurface.id}`}
          cwd={renderedRightPanelSurface.cwd}
          threadRef={activeThreadRef}
        />
      ) : (
        <ComputePanel
          key={`${activeThreadRef.environmentId}:${activeThreadRef.threadId}:${renderedRightPanelSurface.id}`}
          environmentId={activeThreadRef.environmentId}
          cwd={renderedRightPanelSurface.cwd}
          threadRef={activeThreadRef}
          contextId={renderedRightPanelSurface.contextId}
          onRetryClose={() => closeRightPanelSurface(renderedRightPanelSurface)}
        />
      )}
    </Suspense>
  ) : renderedRightPanelSurface?.kind === "scient" &&
    renderedRightPanelSurface.module === "file" &&
    activeThreadRef ? (
    <Suspense fallback={null}>
      <EnvironmentFilePreview
        availableEditors={availableEditors}
        environmentId={activeThreadRef.environmentId}
        keybindings={keybindings}
        surface={renderedRightPanelSurface}
        threadRef={activeThreadRef}
      />
    </Suspense>
  ) : renderedRightPanelSurface?.kind === "scient" &&
    renderedRightPanelSurface.module === "skill" &&
    activeThreadRef ? (
    <Suspense fallback={null}>
      <ScientSkillDocumentPreview
        environmentId={activeThreadRef.environmentId}
        releaseKey={renderedRightPanelSurface.releaseKey}
        threadRef={activeThreadRef}
      />
    </Suspense>
  ) : renderedRightPanelSurface?.kind === "scient" &&
    renderedRightPanelSurface.module === "artifact" ? (
    <Suspense fallback={null}>
      <ScientArtifactPreview
        environmentId={activeThreadRef.environmentId}
        threadRef={activeThreadRef}
        artifact={renderedRightPanelSurface.artifact}
      />
    </Suspense>
  ) : renderedRightPanelSurface?.kind === "scient" &&
    renderedRightPanelSurface.module === "generated-pdf" &&
    activeThreadRef ? (
    <Suspense fallback={null}>
      <GeneratedPdfPreview source={renderedRightPanelSurface.source} threadRef={activeThreadRef} />
    </Suspense>
  ) : renderedRightPanelSurface?.kind === "scient" &&
    renderedRightPanelSurface.module === "source-pdf" &&
    activeThread &&
    activeThreadRef &&
    activeWorkspaceRoot ? (
    <Suspense fallback={null}>
      <SourcePdfPreview
        readerScope={activeThreadRef.threadId}
        citeThread={activeThreadRef}
        attachmentId={renderedRightPanelSurface.attachmentId}
        environmentId={activeThread.environmentId}
        fileName={renderedRightPanelSurface.fileName}
        root={activeWorkspaceRoot}
        sourceId={renderedRightPanelSurface.sourceId}
      />
    </Suspense>
  ) : renderedRightPanelSurface?.kind === "scient" &&
    renderedRightPanelSurface.module === "sources" &&
    activeThread &&
    activeThreadRef &&
    activeProject &&
    activeWorkspaceRoot ? (
    <Suspense fallback={null}>
      <ScientSourcesPanel
        environmentId={activeThread.environmentId}
        threadId={activeThreadRef.threadId}
        root={activeWorkspaceRoot}
        projectTitle={activeProject.title}
        scratch={input.activeProjectIsScratch === true}
        onOpenPdf={openScientSourcePdf}
        onOpenFile={(path, line) => input.openFileSourceSurface(path, line)}
      />
    </Suspense>
  ) : null;
}
