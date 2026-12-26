import { afterEditorPaint } from "./afterEditorPaint";
import { observeVisualTiming } from "./visualTiming";
import { optimisticFileAtom } from "~/components/files/projectFilesQueryState";
import {
  documentViewSubscription,
  isLocalInkEdit,
  withInkEdit,
} from "../markdownEditor/persistence/documentViewNotifications";
import { SourceSessionHistory } from "./sourceSessionHistory";
import { LatexResultFileDigests } from "./latexResultFileDigests";
import { m } from "~/scient/bidi/englishInterfaceMessages";
import { msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { LatexSelect } from "./LatexSelect";
import { LatexResultsStatus } from "../results/LatexResultsStatus";
import {
  recordScientAnalyticsInContext,
  scientAnalyticsProductContext,
  useScientAnalyticsView,
} from "~/scient/analytics/client";
import type { LatexSourceOwner } from "./latexVisualSelection";
import type { LatexVisualOpenResult } from "./LatexVisualEditor";
import type { FilePostRender } from "~/scient/fileSurfaces/StaticTextFileSurface";
import { SourceCitationActions } from "~/scient/fileSurfaces/SourceCitationActions";
import { File, Virtualizer } from "@pierre/diffs/react";
import { useAtomValue } from "@effect/atom-react";
import {
  ArtifactAuthority,
  LogicalDocumentKey,
  type DocumentBindingChange,
} from "@scientfactory/document-artifacts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientLatexBuildSnapshot,
  ScientLatexDiagnostic,
  ScientLatexSyncUnavailableReason,
} from "@t3tools/contracts/scientLatex";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FileCitation } from "@t3tools/contracts/fileCitations";
import { CircleAlert, Ellipsis, LoaderCircle, RotateCw, TriangleAlert, X } from "lucide-react";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import {
  createContext,
  lazy,
  memo,
  useContext,
  Suspense,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";

import { MarkdownSourceSurface } from "~/components/files/FilePreviewPanel";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { MarkdownCiteHandler } from "~/scient/markdownEditor/markdownCitation";
import { LatexVisualSourcePane, type LatexVisualSourceReveal } from "./LatexVisualSourcePane";
import {
  sourcePositionFromPointerEvent,
  type LatexSourceNavigation,
} from "./latexSourceNavigation";
import { useLatexCitationOpener, useLatexSourceCitationOpen } from "./useLatexCitationOpener";
import { projectFileCacheKey } from "~/components/files/fileContentRevision";
import { type DraftId } from "~/composerDraftStore";
import { getLocalStorageItem, setLocalStorageItem, useLocalStorage } from "~/hooks/useLocalStorage";
import { DIFF_SURFACE_THEME_UNSAFE_CSS, resolveDiffThemeName } from "~/lib/diffRendering";
import { cn } from "~/lib/utils";
import { countOverleafConflictBlocks } from "~/scient/overleaf/overleafModel";
import type { LatexFilePresentationRequest, OpenFileOptions } from "~/rightPanelStore";
import { scientificSourceLanguageOverride } from "~/scient/presentation/sourceLanguage";
import { registerShortcutClaim } from "~/scient/keyboard/ownership";
import { useScientSplit } from "~/scient/layout/useScientSplit";
import { documentWasSaved } from "~/scient/markdownEditor/persistence/documentPublication";
import {
  markdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { registerRenameParticipant } from "~/scient/markdownEditor/persistence/renameOpenDocument";
import { ResizeSeparator } from "~/scient/layout/ResizeSeparator";
import type {
  PdfForwardSyncTarget,
  PdfInverseSyncPoint,
  PdfSyncNavigation,
} from "~/scient/pdf/ScientPdfReader";
import { usePdfSaveCopy } from "~/scient/pdf/usePdfSaveCopy";
import { ScientTooltip } from "~/scient/presentation/ScientTooltip";
import { WordFileExportDialog } from "~/scient/wordExport/WordFileExportDialog";
import { ReferenceCheckDialog } from "~/scient/references/ReferenceCheckDialog";

import { documentBindingChanges } from "./bindingChanges";
import { EnglishInterfaceScope } from "../bidi/EnglishInterfaceScope";
import { DockCommandItem } from "../writing/dockChrome";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/components/ui/menu";
import { PanelTabNewWindowItem } from "~/scient/multiWindow/PanelTabNewWindowItem";
import { ReaderButton, IfRowHidden, ReaderRowContext } from "../writing/DocumentReaderControls";
import { DocumentExportMenuItems } from "../documentExport/DocumentExportMenuItems";
import type { DocumentDownloadActions } from "../documentExport/DocumentDownloadMenu";
import { applyVisualFileEdit } from "./latexVisualFileEdit";
import {
  createLatexEditorSourceSnapshot,
  type LatexEditorSourceSnapshot,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";
import { ReaderBarHostContext, type ReaderBarHost } from "../writing/readerBarHost";
import { inkAllowed, loadInkSurface, loadProjectVisual } from "../fileSurfaces/latexSurfaceImports";
import { INCLUDE_PATTERN, UNFOLLOWED } from "./latexIncludePattern";
import { initialPreviewMode, initialSplitPreview } from "./latexPreviewMode";
import { LatexToolchainSetupCard } from "./LatexToolchainSetupCard";
import { isActiveLatexInstall } from "./latexToolchainSetupModel";
import {
  readLatexBuildStatus,
  requestLatexForwardSync,
  requestLatexInverseSync,
  requestLatexPageAnchors,
} from "./client";
import type { LatexBuildPageAnchors } from "./latexPageMarkers";
import { useLatexDocumentResolution } from "./useLatexDocumentResolution";
import { LatexDocumentPreparation } from "./latexOpeningPresentation";
import {
  cancelLatexBuild,
  notifyLatexBindingChange,
  requestLatexRebuild,
  requestManagedLatexInstall,
  startWatchingLatexBuild,
  useLatexBuild,
  type LatexBuildTarget,
} from "./latexBuildStore";
import {
  DEFAULT_LATEX_SPLIT_FRACTION,
  LATEX_PREVIEW_MODE_LABELS,
  LATEX_PREVIEW_MODE_STORAGE_KEY,
  LATEX_PREVIEW_MODES,
  LATEX_SPLIT_PREVIEW_STORAGE_KEY,
  LATEX_SPLIT_PREVIEWS,
  LATEX_SPLIT_KEYBOARD_STEP,
  LATEX_SPLIT_RATIO_STORAGE_KEY,
  LATEX_TOOLCHAIN_MISSING_HINT,
  MIN_LATEX_SPLIT_FRACTION,
  formatLatexDiagnosticLocation,
  latexCompiledFromPath,
  latexDiagnosticRows,
  latexStatusStripModel,
  normalizeLatexSplitFraction,
  type LatexViewerState,
  type ScientLatexPreviewMode,
  type ScientLatexSplitPreview,
} from "./scientLatexSurfaceModel";
import { useLatexSourceRecovery } from "./useLatexSourceRecovery";
import { LatexVisualRecoveryBar } from "./LatexVisualRecovery";
import { useLatexSourceIdentity } from "./visualPdfPublication";
import { prepareLatexDocument } from "./prepareLatexDocument";
import { latexDocumentInputs, type LatexInputState } from "./latexDocumentInputs";
import type { FinishLatexEditing, LatexBackgroundCommit } from "./LatexVisualEditor";
import { useLatexAutoBuild } from "./useLatexAutoBuild";
import {
  DEFAULT_LATEX_COMPILATION,
  LATEX_COMPILATION_STORAGE_KEY,
  normalizeLatexCompilation,
} from "./latexCompilation";
import { observeLatexHeaderFit } from "./observeLatexHeaderFit";
import { LatexCompilerMenu } from "./LatexCompilerControl";
import { changeLatexDocumentCompiler } from "./changeLatexDocumentCompiler";
import { useLatexDocumentCompiler } from "./useLatexDocumentCompiler";
import { settleAfter } from "../sources/settleAfter";
import {
  declaredLatexCompiler,
  isLatexCompilerUnavailable,
  type LatexCompilerChoice,
} from "./latexCompiler";

import "./scient-latex.css";

export interface LatexFileProtection {
  readonly key: string;
  readonly label: string;
  readonly detail: string;
  /** Writing on its way to the file: shown without a warning. */
  readonly quiet: boolean;
}

type LatexPdfDescriptor = ScientLatexBuildSnapshot["descriptor"];

/** What the file header's rename needs to know about a LaTeX file. */
export interface LatexRenameContext {
  /** The main document that includes this file, when it is not the main one. */
  readonly includedBy: string | null;
  /** Unsaved Visual work would be lost by renaming now. */
  readonly blocked: boolean;
  /**
   * The open editors can follow a rename in place: one self-contained file,
   * resolved as its own document, never built, with nothing to recover.
   */
  readonly movable: boolean;
}

interface ScientLatexSurfaceProps {
  /** Receives the exports the file header's download button offers. */
  readonly onDownloadActions: (actions: DocumentDownloadActions | null) => void;
  /**
   * Receives what renaming this file affects: the document that includes it,
   * and whether unsaved Visual work makes renaming wait.
   */
  readonly onRenameContext: (context: LatexRenameContext | null) => void;
  readonly onFileProtection?: (value: LatexFileProtection | null) => void;
  /** A row shown above the editor, such as a new document's template choice. */
  readonly startBar: ReactNode;
  /** Menu items for the document as a template, shown with Export. */
  readonly templateActions: ReactNode;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  /** Root carried by navigation from an already established LaTeX document. */
  readonly latexRootRelativePath: string | null;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onCite?: MarkdownCiteHandler | undefined;
  readonly citationReveal?: FileCitation | undefined;
  /** The working source: the session's draft when there is one. */
  readonly contents: string;
  /** The revision last confirmed on disk. The draft may be ahead of it. */
  readonly revision: string;
  /** Only part of the file was read: it is shown, never edited or assembled. */
  readonly truncated: boolean;
  /**
   * The file's document session, which owns saving for every view of it. Null
   * when the file cannot be edited completely; the source is then read-only.
   */
  readonly persistence: MarkdownPersistenceLease | null;
  readonly resolvedTheme: "light" | "dark";
  readonly revealLine: number | null;
  readonly revealRequestId: number;
  readonly latexPresentationRequest: LatexFilePresentationRequest | null;
  readonly wordWrap: boolean;
  readonly onPostRender: FilePostRender;
  readonly onOpenFileSource: (
    relativePath: string,
    line?: number,
    options?: OpenFileOptions,
  ) => void;
  readonly onLatexPresentationRequestHandled: (
    relativePath: string,
    request: LatexFilePresentationRequest,
  ) => void;
}

const noSubscription = () => () => {};
const ignoreVisualEditing = () => {};

// The undo receipt and deferred view notifications belong to one persistence lease.
function createSourceSession(persistence: MarkdownPersistenceLease | null) {
  return {
    persistence,
    viewSubscribe: persistence ? documentViewSubscription(persistence.subscribe) : noSubscription,
    sourceSession: persistence ? new SourceSessionHistory(persistence) : undefined,
    visualPersistence: persistence ? [persistence] : [],
  };
}

const NO_DIAGNOSTICS: ReadonlyArray<ScientLatexDiagnostic> = [];
const EMPTY_BINDING_CHANGES_ATOM = Atom.make(
  AsyncResult.initial<DocumentBindingChange, never>(false),
).pipe(Atom.withLabel("scient-latex-binding-changes:empty"));

interface LatexSyncNotice {
  readonly label: string;
  readonly message: string;
}

function unsavedSyncNotice(): LatexSyncNotice {
  return {
    label: m(msg("Unsaved changes")),
    message: m(
      msg("Navigation between source and PDF is available once changes are saved and built."),
    ),
  };
}

function syncUnavailableLabel(reason: ScientLatexSyncUnavailableReason): string {
  switch (reason) {
    case "revision-unavailable":
      return m(msg("PDF revision unavailable"));
    case "index-missing":
      return m(msg("Navigation index missing"));
    case "index-invalid":
      return m(msg("Navigation index damaged"));
    case "source-stale":
      return m(msg("Build required"));
    case "navigator-unavailable":
      return m(msg("Navigation needs repair"));
    case "navigator-failed":
      return m(msg("Navigation failed"));
    case "query-timed-out":
      return m(msg("Navigation timed out"));
    case "position-unmapped":
      return m(msg("No source mapping"));
    case "invalid-source":
      return m(msg("Source mismatch"));
  }
}
/**
 * Mirrors the file panel's private editor theming for the read-only half. The
 * editable half is that panel's own component, so it carries the panel's copy.
 */
const FILE_LINK_REVEAL_ATTRIBUTE = "data-file-link-reveal";
const LATEX_EDITOR_UNSAFE_CSS = `
  ${DIFF_SURFACE_THEME_UNSAFE_CSS}

  diffs-container {
    --diffs-bg: var(--code-background, var(--background)) !important;
    --diffs-light-bg: var(--code-background, var(--background)) !important;
    --diffs-dark-bg: var(--code-background, var(--background)) !important;
    background-color: var(--code-background, var(--background)) !important;
    color: var(--code-foreground, var(--foreground)) !important;
  }

  [${FILE_LINK_REVEAL_ATTRIBUTE}][data-line] {
    background-color: light-dark(
      color-mix(
        in lab,
        var(--diffs-computed-diff-line-bg) 82%,
        var(--diffs-bg-selection-override, var(--diffs-selection-base))
      ),
      color-mix(
        in lab,
        var(--diffs-computed-diff-line-bg) 75%,
        var(--diffs-bg-selection-override, var(--diffs-selection-base))
      )
    ) !important;
  }

  [${FILE_LINK_REVEAL_ATTRIBUTE}][data-column-number] {
    background-color: light-dark(
      color-mix(
        in lab,
        var(--diffs-computed-diff-line-bg) 75%,
        var(--diffs-bg-selection-number-override, var(--diffs-selection-base))
      ),
      color-mix(
        in lab,
        var(--diffs-computed-diff-line-bg) 60%,
        var(--diffs-bg-selection-number-override, var(--diffs-selection-base))
      )
    ) !important;
    color: var(--diffs-selection-number-fg) !important;
  }
`;

const LatexProjectVisualEditor = memo(lazy(loadProjectVisual));
const InkSurface = import.meta.env.DEV ? lazy(loadInkSurface) : null;

// The reader slot and its keyboard owner change only when the pane moves.
// Keep those separate from the changing build and draft controls. Context
// updates then reach the controls inside the portal without rendering the
// project, its file sessions and the entire editor for a status change.
const VisualBarContent = createContext<ReaderBarHost | null>(null);
function VisualBarItem({
  name,
}: {
  name: "leading" | "afterSearch" | "afterPage" | "trailing" | "moreActions" | "documentActions";
}) {
  return useContext(VisualBarContent)?.[name] ?? null;
}
const ScientPdfReader = lazy(() =>
  import("~/scient/pdf/ScientPdfReader").then((module) => ({
    default: module.ScientPdfReader,
  })),
);

function useLatexBindingChange(
  environmentId: EnvironmentId,
  snapshot: ScientLatexBuildSnapshot | null,
): DocumentBindingChange | null {
  const atom =
    snapshot === null
      ? EMPTY_BINDING_CHANGES_ATOM
      : documentBindingChanges({
          environmentId,
          input: {
            authority: ArtifactAuthority.make(environmentId),
            logicalDocumentKey: LogicalDocumentKey.make(snapshot.logicalDocumentKey),
          },
        });
  return Option.getOrNull(AsyncResult.value(useAtomValue(atom)));
}

function initialSplitFraction(): number {
  try {
    return normalizeLatexSplitFraction(
      getLocalStorageItem(LATEX_SPLIT_RATIO_STORAGE_KEY, Schema.Number),
    );
  } catch (error) {
    console.error(error);
    return DEFAULT_LATEX_SPLIT_FRACTION;
  }
}

function persist<T, E>(key: string, value: T, schema: Schema.Codec<T, E>): void {
  try {
    setLocalStorageItem(key, value, schema);
  } catch (error) {
    console.error(error);
  }
}

function LatexPendingViewer(props: { readonly label: string }) {
  return (
    <div className="scient-latex-placeholder">
      <LoaderCircle className="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
      <p>{props.label}</p>
    </div>
  );
}

const VIEW_SWITCH = ".scient-latex-modes:not(.scient-latex-split-modes)";
/** What the header row gives up, in order, when it runs out of room. */
const HEADER_FIT_STEPS = [
  "zoom",
  "page",
  "sidebar",
  "status",
  "search-short",
  "split",
  "search-icon",
  "separators",
  "percent",
  "page-number",
  "wrap",
] as const;
const SPLIT_SWITCH = ".scient-latex-split-modes";

function LatexDiagnosticsRow(props: {
  readonly diagnostic: ScientLatexDiagnostic;
  readonly workspaceRoot: string;
  readonly onNavigate: (relativePath: string, line?: number) => void;
}) {
  const location = formatLatexDiagnosticLocation(props.diagnostic, props.workspaceRoot);
  const navigable = props.diagnostic.file !== null;
  return (
    <li className="scient-latex-diagnostic">
      {props.diagnostic.severity === "error" ? (
        <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
      ) : (
        <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
      )}
      {navigable ? (
        <button
          type="button"
          className="scient-latex-diagnostic-link"
          onClick={() =>
            props.onNavigate(props.diagnostic.file!, props.diagnostic.line ?? undefined)
          }
        >
          {location === null ? null : (
            <span className="scient-latex-diagnostic-location">{location}</span>
          )}
          <span className="scient-latex-diagnostic-message">{props.diagnostic.message}</span>
        </button>
      ) : (
        <span className="scient-latex-diagnostic-message">{props.diagnostic.message}</span>
      )}
    </li>
  );
}

/** A file too large to edit reads the same way it does in the file panel. */
function LatexReadOnlyHalf(props: {
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onCite?: MarkdownCiteHandler | undefined;
  readonly cwd: string;
  readonly relativePath: string;
  readonly contents: string;
  readonly resolvedTheme: "light" | "dark";
  readonly wordWrap: boolean;
  readonly onPostRender: FilePostRender;
}) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const baseline = () => props.contents;
  const ready = () => true;
  return (
    <div ref={setViewport} className="flex min-h-0 flex-1">
      {props.threadRef ? (
        <SourceCitationActions
          editor={null}
          viewport={viewport}
          target={{ ...props.threadRef, cwd: props.cwd, path: props.relativePath }}
          baseline={baseline}
          ready={ready}
          staticSource={props.contents}
          onCite={props.onCite}
          revealId={0}
        />
      ) : null}
      <Virtualizer
        className="file-preview-virtualizer min-h-0 flex-1 overflow-auto"
        config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
      >
        <File
          file={{
            name: props.relativePath,
            contents: props.contents,
            ...scientificSourceLanguageOverride(props.relativePath),
            cacheKey: projectFileCacheKey(props.cwd, props.relativePath, props.contents),
          }}
          options={{
            disableFileHeader: true,
            overflow: props.wordWrap ? "wrap" : "scroll",
            theme: resolveDiffThemeName(props.resolvedTheme),
            themeType: props.resolvedTheme,
            unsafeCSS: LATEX_EDITOR_UNSAFE_CSS,
            onPostRender: props.onPostRender,
          }}
          className="min-h-full"
        />
      </Virtualizer>
    </div>
  );
}

/**
 * Only what the viewer half actually renders. Handing it the whole build entry
 * would put `requesting` and `error` — which change on every rebuild and every
 * lost poll — inside the memo's comparison, and the point of the memo is that
 * none of that reaches the PDF reader.
 */
interface LatexViewerPaneProps {
  readonly readerScope: string;
  readonly descriptor: LatexPdfDescriptor;
  readonly readerKey: string | null;
  readonly viewer: LatexViewerState;
  readonly toolchainMissing: boolean;
  readonly failureLine: string | null;
  readonly syncNavigation?: PdfSyncNavigation;
  /** The conversation Ask in chat quotes into; a new, unsent conversation has none yet. */
  readonly citeThread?: ScopedThreadRef | undefined;
}

/**
 * The viewer half behind its own memo boundary. Typing in the source half, a
 * divider drag, and a layout change all re-render the surface; none of them is
 * news to the PDF reader, and re-rendering it would cost the reader its page.
 */
const LatexViewerPane = memo(function LatexViewerPane({
  descriptor,
  readerScope,
  readerKey,
  viewer,
  toolchainMissing,
  failureLine,
  syncNavigation,
  citeThread,
}: LatexViewerPaneProps) {
  const gt = useGT();
  return (
    <div className="scient-latex-pane">
      {descriptor !== null && readerKey !== null ? (
        <Suspense fallback={<LatexPendingViewer label={gt`Opening PDF…`} />}>
          <ScientPdfReader
            showStaleNotice={false}
            key={readerKey}
            source={descriptor}
            readerScope={readerScope}
            citeThread={citeThread}
            {...(syncNavigation === undefined ? {} : { syncNavigation })}
          />
        </Suspense>
      ) : toolchainMissing ? (
        <div className="scient-latex-placeholder">
          <p>
            <T>Install LaTeX tools using the document notice above to create its PDF.</T>
          </p>
        </div>
      ) : viewer === "diagnostics" ? (
        <div className="scient-latex-placeholder">
          <CircleAlert className="size-5 text-destructive" aria-hidden="true" />
          <h2>
            <T>This document did not build</T>
          </h2>
          <p>{failureLine ?? gt`Check the build messages above.`}</p>
        </div>
      ) : viewer === "building" ? (
        <LatexPendingViewer label={gt`Building…`} />
      ) : (
        <div className="scient-latex-placeholder">
          <p>
            <T>
              Choose Rebuild PDF to create the typeset document with your local TeX installation.
            </T>
          </p>
        </div>
      )}
    </div>
  );
});

interface SourceSyncPosition {
  readonly line: number;
  readonly column: number;
}

interface LatexSourceBinding {
  readonly documentId: string | null;
  readonly editVersion: number;
  readonly snapshot: LatexEditorSourceSnapshot;
}

/**
 * A new snapshot for each document version. Identical bytes reached through
 * another edit are a new version, so the version is an input here: the
 * compiler caches a call by its arguments.
 */
function bindLatexSource(
  documentId: string | null,
  editVersion: number,
  source: string,
): LatexSourceBinding {
  return { documentId, editVersion, snapshot: createLatexEditorSourceSnapshot(source) };
}

interface VisualOpeningObservation {
  readonly key: string;
  readonly reportOpen: (result: LatexVisualOpenResult) => void;
  readonly reportSourceFallback: () => void;
}

// Keep the analytics receipt in a leaf so recording it does not render the editor again.
function VisualOpeningAnalytics({
  environmentId,
  openingKey,
  ref,
}: {
  environmentId: EnvironmentId;
  openingKey: string;
  ref: Ref<VisualOpeningObservation>;
}) {
  const [result, setResult] = useState<LatexVisualOpenResult | null>(null);
  const firstResult = useRef<LatexVisualOpenResult | null>(null);
  const fallbackReported = useRef(false);
  useImperativeHandle(
    ref,
    () => ({
      key: openingKey,
      reportOpen(next) {
        if (firstResult.current !== null) return;
        firstResult.current = next;
        setResult(next);
      },
      reportSourceFallback() {
        const opened = firstResult.current;
        if (
          fallbackReported.current ||
          (opened?.outcome !== "unavailable" && opened?.outcome !== "open-error")
        )
          return;
        fallbackReported.current = true;
        try {
          const context = scientAnalyticsProductContext(environmentId);
          if (context)
            recordScientAnalyticsInContext(environmentId, context, {
              name: "latex.visual.source-fallback",
              properties: opened,
            });
        } catch {
          // Analytics is best-effort, including when the prepared connection disappears.
        }
      },
    }),
    [environmentId, openingKey],
  );
  useScientAnalyticsView(
    result ? { name: "latex.visual.opened", properties: result } : null,
    environmentId,
    openingKey,
    true,
  );
  return null;
}

// The file panel creates fresh template elements on every header update.
// Route them directly to their slots, including menus inside the portal.
type TemplateSlots = Pick<ScientLatexSurfaceProps, "startBar" | "templateActions">;
const TemplateContent = createContext<TemplateSlots | null>(null);
function TemplateItem({ name }: { name: keyof TemplateSlots }) {
  return useContext(TemplateContent)?.[name] ?? null;
}

// Only the header, build policy and draft-sensitive controls need the
// painted status. Command guards continue to read the synchronous ref.
const VisualDraft = createContext(false);

function LatexFileStatus({
  autoBuild,
  downloads,
  rename,
  renameReadyRef,
  buildBusy,
  visualDraftKey,
  issue,
  pending,
  onFileProtection,
  onDownloadActions,
  onRenameContext,
}: {
  autoBuild: Parameters<typeof useLatexAutoBuild>[0];
  downloads: DocumentDownloadActions;
  rename: LatexRenameContext;
  renameReadyRef: { current: boolean };
  buildBusy: boolean;
  visualDraftKey: string;
  issue: "partial" | "memory" | "conflict" | "recovery" | "failure" | null;
  pending: boolean;
  onFileProtection: ScientLatexSurfaceProps["onFileProtection"];
  onDownloadActions: ScientLatexSurfaceProps["onDownloadActions"];
  onRenameContext: ScientLatexSurfaceProps["onRenameContext"];
}) {
  const gt = useGT();
  const draft = useContext(VisualDraft);
  useLatexAutoBuild({ ...autoBuild, blocked: draft || autoBuild.blocked });
  const pdfExportDisabled = draft || downloads.pdfDisabled;
  const wordExportDisabled = draft || downloads.wordDisabled;
  const { pdf: exportPdf, word: exportWord, pdfUnavailableReason } = downloads;
  // The file header's download button offers the same exports.
  const downloadActions = useRef({ pdf: exportPdf, word: exportWord });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the export actions for the parent callback to invoke
  useLayoutEffect(() => {
    downloadActions.current = { pdf: exportPdf, word: exportWord };
  });
  // Publish exports and rename in the same commit as file protection so
  // one draft transition produces one update of the shared file header.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes download actions to the parent through its imperative callback
  useLayoutEffect(() => {
    onDownloadActions({
      pdf: () => downloadActions.current.pdf(),
      pdfDisabled: pdfExportDisabled,
      pdfUnavailableReason,
      word: () => downloadActions.current.word(),
      wordDisabled: wordExportDisabled,
    });
  }, [onDownloadActions, pdfExportDisabled, wordExportDisabled, pdfUnavailableReason]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the parent download actions on unmount
  useLayoutEffect(() => () => onDownloadActions(null), [onDownloadActions]);
  const protection = issue ?? (draft ? "draft" : pending ? "pending" : null);
  const [label, detail] =
    protection === "memory"
      ? [
          gt`Keep open`,
          gt`The recovery copy could not be stored. Keep this document open and copy your writing.`,
        ]
      : protection === "conflict"
        ? [
            gt`File changed`,
            gt`Unsaved writing is held in Visual. Review the source change before saving.`,
          ]
        : protection === "recovery"
          ? [
              gt`Recovery`,
              gt`Unsaved work needs review. Open its editor to compare or copy the recovered text.`,
            ]
          : protection === "partial"
            ? [gt`Partial file`, gt`The file is incomplete. Editing is unavailable.`]
            : protection === "failure"
              ? [gt`Not saved`, gt`Review the document's save notice before retrying.`]
              : protection === "pending"
                ? [gt`Saving…`, gt`Your changes are being saved to the project file.`]
                : [gt`Draft`, gt`Visual has input that has not reached the project file.`];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish the file protection notice to the shared header before paint
  useLayoutEffect(() => {
    // Writing on its way to the file is the ordinary state, not a warning.
    onFileProtection?.(
      protection ? { key: visualDraftKey, label, detail, quiet: issue === null } : null,
    );
  }, [onFileProtection, visualDraftKey, protection, label, detail, issue]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clear the shared header notice when this file detaches
  useLayoutEffect(() => () => onFileProtection?.(null), [onFileProtection]);
  const renameIncludedBy = rename.includedBy;
  const renameBlocked = draft || rename.blocked;
  const renameMovable = !draft && rename.movable;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes rename context to the parent through its imperative callback
  useLayoutEffect(() => {
    onRenameContext({
      includedBy: renameIncludedBy,
      blocked: renameBlocked,
      movable: renameMovable,
    });
  }, [onRenameContext, renameIncludedBy, renameBlocked, renameMovable]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring rename readiness for the rename participant to read
  useLayoutEffect(() => {
    renameReadyRef.current = !renameBlocked && !buildBusy;
  }, [renameReadyRef, renameBlocked, buildBusy]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the parent rename context on unmount
  useLayoutEffect(() => () => onRenameContext(null), [onRenameContext]);
  return null;
}

// The LaTeX editor's interface is English, left to right, in every app language; the document
// keeps its own language and direction.
export const ScientLatexSurface = memo(function ScientLatexSurface(props: ScientLatexSurfaceProps) {
  // The dock recreates these two handlers when the composer changes. Neither
  // is render data. Forward the latest committed callback without broadcasting
  // a new set of contexts to every mounted node view on a draft transition.
  const onCite = useStableCallback<Parameters<MarkdownCiteHandler>, boolean>(
    (...args) => props.onCite?.(...args) ?? false,
  );
  const onPostRender = useStableCallback(props.onPostRender);
  const { startBar, templateActions, ...surface } = props;
  const templates = { startBar, templateActions };
  const [draft, setDraft] = useState(false);

  return (
    <EnglishInterfaceScope>
      <TemplateContent value={templates}>
        <VisualDraft value={draft}>
          <MemoLatexSurface
            {...surface}
            setHasLocalVisualDraft={setDraft}
            onCite={props.onCite ? onCite : props.onCite}
            onPostRender={onPostRender}
          />
        </VisualDraft>
      </TemplateContent>
    </EnglishInterfaceScope>
  );
});

const MemoLatexSurface = memo(LatexSurface);

function LatexSurface(
  props: Omit<ScientLatexSurfaceProps, keyof TemplateSlots> & {
    setHasLocalVisualDraft: (pending: boolean) => void;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const savePdfCopy = usePdfSaveCopy(props.environmentId);
  const [exportingPdf, setExportingPdf] = useState(false);
  const visualDraftKey = `${props.environmentId}\0${props.cwd}\0${props.relativePath}`;
  const [manualRootSelection, setManualRootSelection] = useState<{
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
    readonly sourceRelativePath: string;
    readonly carriedRootRelativePath: string | null;
    readonly selectedRootRelativePath: string;
  } | null>(null);
  const selectedRootRelativePath =
    manualRootSelection !== null &&
    manualRootSelection.environmentId === props.environmentId &&
    manualRootSelection.workspaceRoot === props.cwd &&
    manualRootSelection.sourceRelativePath === props.relativePath &&
    manualRootSelection.carriedRootRelativePath === props.latexRootRelativePath
      ? manualRootSelection.selectedRootRelativePath
      : (props.latexRootRelativePath ?? undefined);
  // An in-place rename moved this document here: until the new path is
  // resolved, the old resolution stands for it, so nothing reloads.
  const [moved, setMoved] = useState<{ readonly from: string; readonly to: string } | null>(null);
  const documentId = props.persistence?.documentId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the persistence registry move notifications for this document until unmount
  useEffect(
    () =>
      documentId === null
        ? undefined
        : markdownPersistenceRegistry.onMoved((move) => {
            if (move.documentId === documentId)
              setMoved({ from: move.from.relativePath, to: move.to.relativePath });
          }),
    [documentId],
  );
  const resolution = useLatexDocumentResolution({
    environmentId: props.environmentId,
    workspaceRoot: props.cwd,
    sourceRelativePath: props.relativePath,
    sourceRevision: props.revision,
    lease: documentId,
    ...(moved?.to === props.relativePath ? { movedFrom: moved.from } : {}),
    ...(selectedRootRelativePath === undefined
      ? {}
      : { contextRootRelativePath: selectedRootRelativePath }),
  });
  const resolvedRootRelativePath =
    resolution.result?._tag === "resolved" ? resolution.result.rootRelativePath : null;
  // A failed refresh leaves nothing to build, but the open document and its
  // unsaved input stay with the root they had.
  const openRootRelativePath = resolvedRootRelativePath ?? resolution.establishedRootRelativePath;
  // The last subscriber leaving tears down both requests. Keep this identity
  // stable across status replies, including builds without compiler memoization.
  const nextTarget: LatexBuildTarget | null =
    resolvedRootRelativePath === null
      ? null
      : {
          environmentId: props.environmentId,
          cwd: props.cwd,
          relativePath: resolvedRootRelativePath,
        };
  const [watchedTarget, setWatchedTarget] = useState(nextTarget);
  const target =
    watchedTarget?.environmentId === nextTarget?.environmentId &&
    watchedTarget?.cwd === nextTarget?.cwd &&
    watchedTarget?.relativePath === nextTarget?.relativePath
      ? watchedTarget
      : nextTarget;
  if (target !== watchedTarget) setWatchedTarget(target);
  const build = useLatexBuild(target);
  const bindingChange = useLatexBindingChange(props.environmentId, build.snapshot);
  const status = latexStatusStripModel(build, props.cwd, messages);
  const resultsRootPath =
    resolvedRootRelativePath ?? props.latexRootRelativePath ?? props.relativePath;
  const resultFileScope = JSON.stringify([props.environmentId, props.cwd, resultsRootPath]);
  const [resultFileDigests, setResultFileDigests] = useState<{
    scope: string;
    digests: Readonly<Record<string, string>>;
  } | null>(null);
  const receiveResultFileDigests = useStableCallback(
    (digests: Readonly<Record<string, string>>) => {
      setResultFileDigests((current) =>
        current?.scope === resultFileScope &&
        JSON.stringify(current.digests) === JSON.stringify(digests)
          ? current
          : { scope: resultFileScope, digests },
      );
    },
  );
  const [preferredMode, setPreferredMode] = useState(
    () => props.latexPresentationRequest?.mode ?? initialPreviewMode(),
  );
  const [splitPreview, setSplitPreview] = useState(initialSplitPreview);
  const [splitFraction, setSplitFraction] = useState(initialSplitFraction);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const { setHasLocalVisualDraft } = props;
  const finishVisualEditingRef = useRef<FinishLatexEditing | null>(null);
  const backgroundVisualCommitRef = useRef<LatexBackgroundCommit | null>(null);
  const localVisualDraftRef = useRef(false);
  const [lastEditAt, setLastEditAt] = useState(0);
  const [visualProjectState, setVisualProjectState] = useState<{
    pending: boolean;
    error: string | null;
    sourceKey?: string;
  }>({ pending: false, error: null });
  const [storedCompilation] = useLocalStorage(
    LATEX_COMPILATION_STORAGE_KEY,
    DEFAULT_LATEX_COMPILATION,
    Schema.String,
  );
  const compilationMode = normalizeLatexCompilation(storedCompilation);
  const [syncNotice, setSyncNotice] = useState<LatexSyncNotice | null>(null);
  const [wordExportOpen, setWordExportOpen] = useState(false);
  const [referenceCheckOpen, setReferenceCheckOpen] = useState(false);
  // The build messages card is temporary: a click anywhere else closes it.
  const diagnosticsCard = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for outside pointer and Escape key events on the document while the diagnostics card is open
  useEffect(() => {
    if (!diagnosticsOpen) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (diagnosticsCard.current?.contains(target)) return;
      if (target.closest("[data-diagnostics-toggle]")) return;
      setDiagnosticsOpen(false);
    };
    // Opening the card leaves focus on the control that opened it, in the
    // header row; Escape from there closes it, as it does from inside the card.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (!(target instanceof Element) || !surfaceRef.current?.contains(target)) return;
      if (!target.closest(".scient-latex-toolbar")) return;
      event.preventDefault();
      setDiagnosticsOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [diagnosticsOpen]);
  // The reader controls (sidebar, page, zoom, search) join this header row in PDF and Visual.
  const [readerSlot, setReaderSlot] = useState<HTMLElement | null>(null);
  const [hostedReaders, setHostedReaders] = useState(0);
  const switchKeepsFocus = useRef<string | null>(null);
  const [headerRow, setHeaderRow] = useState<HTMLDivElement | null>(null);
  const onReaderHosted = useStableCallback((hosted: boolean) => {
    setHostedReaders((count) => count + (hosted ? 1 : -1));
  });
  const { persistence } = props;
  const [session, setSession] = useState(() => createSourceSession(persistence));
  const currentSession =
    session.persistence === persistence ? session : createSourceSession(persistence);
  if (currentSession !== session) setSession(currentSession);
  const { viewSubscribe, sourceSession, visualPersistence } = currentSession;
  const workingSnapshot = useSyncExternalStore(
    viewSubscribe,
    () => persistence?.getSnapshot() ?? null,
  );
  // The snapshot Visual edits against: kept while the session's version and
  // source still match it, so an accepted edit keeps the snapshot it returned.
  const [renderedBinding, setRenderedBinding] = useState<LatexSourceBinding | null>(null);
  // The canvas commits directly. When the panel next reads its lease, reuse
  // the accepted identity even if a save completed before the view refreshed.
  const [inkReceipt] = useState(() => new WeakMap<object, LatexSourceBinding>());
  const workingSource = workingSnapshot?.draftSource ?? props.contents;
  // Scient's Overleaf conflict marks make any build fail; say what to settle instead.
  const overleafConflicts = countOverleafConflictBlocks(workingSource);
  let currentBinding = renderedBinding;
  if (
    currentBinding === null ||
    currentBinding.documentId !== documentId ||
    currentBinding.editVersion !== (workingSnapshot?.editVersion ?? -1) ||
    currentBinding.snapshot.source !== workingSource
  ) {
    const receipt = persistence && inkReceipt.get(persistence);
    if (
      receipt &&
      receipt.documentId === documentId &&
      receipt.editVersion === workingSnapshot?.editVersion &&
      receipt.snapshot.source === workingSource
    ) {
      // A receipt already has stable identity. Copying it into state would
      // restart this render on every edit.
      currentBinding = receipt;
    } else {
      currentBinding = bindLatexSource(
        documentId,
        workingSnapshot?.editVersion ?? -1,
        workingSource,
      );
      setRenderedBinding(currentBinding);
    }
  }
  // Edits are validated against the latest binding, including one an accepted
  // edit installed before the next render.
  const sourceBinding = useRef(currentBinding);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the current source binding for edit handlers to read
  useLayoutEffect(() => {
    sourceBinding.current = currentBinding;
  }, [currentBinding]);
  const editorSourceSnapshot = currentBinding.snapshot;
  const sourceRecovery = useLatexSourceRecovery(persistence, visualDraftKey, preferredMode);
  // Unsaved, saving, or waiting on a conflict or a failed save.
  const sourcePending = workingSnapshot?.pending ?? false;
  // A rename holds the document: no edits until it has moved or failed.
  const renaming = workingSnapshot?.editingBlocked ?? false;
  // A conflict or a failed save: the session's notice is asking for a decision.
  const sourceNeedsAttention =
    workingSnapshot !== null &&
    (workingSnapshot.conflict !== null || workingSnapshot.error !== null);
  const [forwardSyncTarget, setForwardSyncTarget] = useState<PdfForwardSyncTarget | null>(null);
  const [handledRevealRequestId, setHandledRevealRequestId] = useState<number | null>(null);
  const [finishedVisualRevealRequestId, setFinishedVisualRevealRequestId] = useState<number | null>(
    null,
  );
  const lastBindingChangeRef = useRef<DocumentBindingChange | null>(null);
  const syncRequestRef = useRef(0);
  const pdfPageRef = useRef<number | null>(null);

  const presentationInputs = [
    props.latexPresentationRequest,
    props.onLatexPresentationRequestHandled,
    props.relativePath,
    props.revealRequestId,
  ] as const;
  const [previousPresentationInputs, setPreviousPresentationInputs] = useState<
    readonly unknown[] | null
  >(null);
  if (
    previousPresentationInputs === null ||
    presentationInputs.some((value, index) => value !== previousPresentationInputs[index])
  ) {
    setPreviousPresentationInputs(presentationInputs);
    const request = props.latexPresentationRequest;
    if (request !== null) {
      setPreferredMode(request.mode);
      if (request.mode === "visual") setSplitPreview("visual");
      setHandledRevealRequestId(props.revealRequestId);
    }
  }
  const acknowledgePresentation = props.onLatexPresentationRequestHandled;
  const acknowledgePresentationRequest = useEffectEvent(
    (
      _revealRequestId: number,
      _request: typeof props.latexPresentationRequest,
      _acknowledge: typeof acknowledgePresentation,
      _path: string,
    ) => {
      const request = props.latexPresentationRequest;
      if (request === null) return;
      // Visual stays mounted while hidden, so its pending input still settles.
      finishVisualEditingRef.current?.();
      if (request.mode === "visual")
        persist(LATEX_SPLIT_PREVIEW_STORAGE_KEY, "visual", Schema.String);
      acknowledgePresentation(props.relativePath, request);
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acknowledges the presentation request with the parent through its imperative callback
  useEffect(
    () =>
      acknowledgePresentationRequest(
        props.revealRequestId,
        props.latexPresentationRequest,
        acknowledgePresentation,
        props.relativePath,
      ),
    [
      props.latexPresentationRequest,
      acknowledgePresentation,
      props.relativePath,
      props.revealRequestId,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts watching the build target over the environment connection until the target changes
  useEffect(() => (target === null ? undefined : startWatchingLatexBuild(target)), [target]);
  const previousBindingTarget = useRef(target);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies the binding-change registry when the watcher observes a new binding change
  useEffect(() => {
    if (previousBindingTarget.current !== target) {
      previousBindingTarget.current = target;
      lastBindingChangeRef.current = null;
    }
    if (bindingChange === null || lastBindingChangeRef.current === bindingChange) return;
    lastBindingChangeRef.current = bindingChange;
    if (target !== null) notifyLatexBindingChange(target);
  }, [bindingChange, target]);

  const { onOpenFileSource, revealLine, revealRequestId } = props;
  const [visualSourceReveal, setVisualSourceReveal] = useState<LatexVisualSourceReveal | null>(
    null,
  );
  const visualSourceRequest = useRef(0);
  const [visualNavigation, setVisualNavigation] = useState<LatexSourceNavigation | null>(null);
  const navigateVisual = (path: string, source: string, line: number) => {
    visualSourceRequest.current += 1;
    setVisualNavigation({ path, source, line, requestId: visualSourceRequest.current });
  };
  const navigationScope = `${props.environmentId}\0${props.cwd}\0${props.relativePath}\0${props.revealRequestId}`;
  const [previousNavigationScope, setPreviousNavigationScope] = useState(navigationScope);
  if (previousNavigationScope !== navigationScope) {
    setPreviousNavigationScope(navigationScope);
    setVisualSourceReveal(null);
    setVisualNavigation(null);
  }
  const citationSourceReveal =
    props.citationReveal?.latex && !props.citationReveal.sourceSelection
      ? {
          path: props.citationReveal.path,
          requestId: props.revealRequestId,
          citation: props.citationReveal,
        }
      : null;
  const linkedSourceReveal =
    preferredMode === "split" ? (visualSourceReveal ?? citationSourceReveal) : citationSourceReveal;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks edit time and notifies binding changes on save
  useEffect(() => {
    if (persistence === null) return;
    let previous = persistence.getSnapshot();
    return persistence.subscribe(() => {
      const next = persistence.getSnapshot();
      const before = previous;
      previous = next;
      // Ink already invalidates both the build key and the install intent
      // through editVersion. Avoid scheduling React inside its key handler.
      if (next.editVersion !== before.editVersion && !isLocalInkEdit(persistence.subscribe)) {
        setLastEditAt(Date.now());
      }
      if (documentWasSaved(before, next) && target !== null) notifyLatexBindingChange(target);
    });
  }, [persistence, target]);
  // Visual and Source edit one working source, the session's. An edit made on
  // any other text is refused.

  const handleVisualEdit = (
    request: LatexVisualEditRequest,
    ink = false,
  ): LatexVisualEditOutcome => {
    const refuse = (reason: string): LatexVisualEditOutcome => ({ accepted: false, reason });
    if (persistence === null) return refuse(gt`The source session is unavailable.`);
    const bound = sourceBinding.current;
    const current = persistence.getSnapshot();
    if (bound === null) return refuse(gt`The source snapshot is unavailable.`);
    // A change elsewhere never stops the author's text: the session keeps it
    // and offers the other version.
    if (current.editingBlocked || sourceRecovery.blocked)
      return refuse(gt`The source session is waiting for recovery or another operation.`);
    if (
      request.snapshot.id !== bound.snapshot.id ||
      bound.documentId !== persistence.documentId ||
      bound.editVersion !== current.editVersion ||
      bound.snapshot.source !== current.draftSource
    )
      return refuse(gt`The source changed while this edit was being prepared.`);
    const apply = () => applyVisualFileEdit(persistence, bound.editVersion, request);
    const { environmentId, cwd, relativePath } = persistence.target;
    const outcome = ink
      ? withInkEdit(
          persistence.subscribe,
          apply,
          markdownPersistenceRegistry.subscribe,
          optimisticFileAtom(environmentId, cwd, relativePath),
        )
      : apply();
    if (!outcome.accepted || outcome.snapshot === request.snapshot) return outcome;
    const nextBinding = {
      documentId: persistence.documentId,
      editVersion: persistence.getSnapshot().editVersion,
      snapshot: outcome.snapshot,
    };
    sourceBinding.current = nextBinding;
    if (ink) inkReceipt.set(persistence, nextBinding);
    else setRenderedBinding(nextBinding);
    return outcome;
  };

  const handleInkEdit = useStableCallback((request: LatexVisualEditRequest) =>
    handleVisualEdit(request, true),
  );

  // A reveal asks for a line of source, so a document parked on the PDF shows
  // its source until the reader picks a layout again. The file panel's
  // rendered-markdown branch resolves the same conflict the same way.
  const revealRequested = revealLine !== null && handledRevealRequestId !== revealRequestId;
  const visualRevealNeedsFinish =
    revealRequested &&
    preferredMode === "visual" &&
    finishedVisualRevealRequestId !== revealRequestId;
  // Keep Visual mounted through one transaction boundary before switching to Split so its layout
  // effect checkpoints the live textarea. Complete that external editor before React removes its
  // interaction layer; the intermediate state stays before paint.
  const finishVisualForReveal = useStableCallback((requestId: number) => {
    finishVisualEditingRef.current?.();
    setFinishedVisualRevealRequestId(requestId);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finishes the visual reveal once the reveal request needs it, through the imperative finish callback
  useLayoutEffect(() => {
    if (!visualRevealNeedsFinish) return;
    finishVisualForReveal(revealRequestId);
  }, [finishVisualForReveal, revealRequestId, visualRevealNeedsFinish]);
  const revealPending = revealRequested && !visualRevealNeedsFinish;
  const mode =
    revealPending && (preferredMode === "pdf" || preferredMode === "visual")
      ? "split"
      : preferredMode;
  const sourceIdentity = useLatexSourceIdentity(props.contents, !sourcePending);
  const compiledRevision = build.snapshot?.visualSourceRevisions?.[props.relativePath];
  const pdfMatchesBuffer =
    sourceIdentity !== null &&
    sourceIdentity.revision === compiledRevision &&
    build.snapshot?.state === "succeeded";
  const selectSplitPreview = (next: ScientLatexSplitPreview) => {
    finishVisualEditingRef.current?.();
    setSplitPreview(next);
    persist(LATEX_SPLIT_PREVIEW_STORAGE_KEY, next, Schema.String);
  };

  const commitSplitFraction = (fraction: number) => {
    setSplitFraction(fraction);
    persist(LATEX_SPLIT_RATIO_STORAGE_KEY, fraction, Schema.Number);
  };
  const { containerRef, primaryPaneRef, separatorHandlers } = useScientSplit({
    active: mode === "split",
    fraction: splitFraction,
    minimum: MIN_LATEX_SPLIT_FRACTION,
    fallback: DEFAULT_LATEX_SPLIT_FRACTION,
    keyboardStep: LATEX_SPLIT_KEYBOARD_STEP,
    onCommit: commitSplitFraction,
  });
  const citationOpener = useLatexCitationOpener({
    environmentId: props.environmentId,
    root: props.cwd,
    threadRef: props.threadRef,
    documentPath: props.relativePath,
  });
  const linkedSourcePane =
    (mode === "split" && persistence !== null && !sourceRecovery.blocked) || !!linkedSourceReveal;
  const sourceCitation = useLatexSourceCitationOpen(linkedSourcePane ? null : citationOpener, () =>
    persistence === null || sourceRecovery.blocked
      ? props.contents
      : persistence.getSnapshot().draftSource,
  );

  const diagnostics = build.snapshot?.diagnostics ?? NO_DIAGNOSTICS;
  const diagnosticRows = latexDiagnosticRows(diagnostics);
  const descriptor = build.snapshot?.descriptor ?? null;
  const descriptorRevision = descriptor?._tag === "generated-pdf" ? descriptor.revisionId : null;
  // Visual's page markers: where the pages of the last build begin, by file
  // and line. Visual places them only in files holding exactly the revision
  // that build compiled, then keeps them through edits as hints.
  const [pageAnchors, setPageAnchors] = useState<LatexBuildPageAnchors | null>(null);
  const buildRoot = build.snapshot?.rootRelativePath ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests page anchors over the environment connection, aborted when the build descriptor changes
  useEffect(() => {
    if (!pdfMatchesBuffer || descriptor?._tag !== "generated-pdf" || buildRoot === null) return;
    const key = `${descriptor.artifactId}:${descriptor.revisionId}`;
    const request = new AbortController();
    void requestLatexPageAnchors(
      props.environmentId,
      {
        workspaceRoot: props.cwd,
        rootRelativePath: buildRoot,
        artifactId: descriptor.artifactId,
        revisionId: descriptor.revisionId,
      },
      request.signal,
    )
      .then((result) => {
        if (request.signal.aborted || result._tag !== "found") return;
        setPageAnchors({
          key,
          pageCount: result.pageCount,
          anchors: result.anchors,
          sourceRevisions: result.sourceRevisions,
        });
      })
      .catch(() => {});
    return () => request.abort();
  }, [pdfMatchesBuffer, descriptor, buildRoot, props.cwd, props.environmentId]);
  const [previousDescriptorRevision, setPreviousDescriptorRevision] = useState(descriptorRevision);
  if (previousDescriptorRevision !== descriptorRevision) {
    setPreviousDescriptorRevision(descriptorRevision);
    setForwardSyncTarget(null);
    setSyncNotice(null);
  }
  const resetSyncForRevision = useEffectEvent((_revision: typeof descriptorRevision) => {
    syncRequestRef.current += 1;
    pdfPageRef.current = null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets sync state when the PDF descriptor revision changes
  useEffect(() => resetSyncForRevision(descriptorRevision), [descriptorRevision]);

  // A forward answer belongs to one source, build and PDF.
  const forwardSyncInputs = [
    props.environmentId,
    props.cwd,
    props.relativePath,
    props.contents,
    props.revision,
    sourceIdentity?.revision,
    compiledRevision,
    descriptor,
    build.snapshot?.state,
    build.snapshot?.rootRelativePath,
    build.snapshot?.pendingRerun,
    status.stale,
  ] as const;
  const [previousForwardSyncInputs, setPreviousForwardSyncInputs] =
    useState<readonly unknown[]>(forwardSyncInputs);
  if (forwardSyncInputs.some((value, index) => value !== previousForwardSyncInputs[index])) {
    setPreviousForwardSyncInputs(forwardSyncInputs);
    setForwardSyncTarget(null);
  }
  const retireForwardSync = useEffectEvent((..._changes: readonly unknown[]) => {
    syncRequestRef.current += 1;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retires stale forward-sync answers when any sync input changes
  useLayoutEffect(
    () =>
      retireForwardSync(
        props.environmentId,
        props.cwd,
        props.relativePath,
        props.contents,
        props.revision,
        sourceIdentity?.revision,
        compiledRevision,
        descriptor,
        build.snapshot?.state,
        build.snapshot?.rootRelativePath,
        build.snapshot?.pendingRerun,
        status.stale,
      ),
    [
      props.environmentId,
      props.cwd,
      props.relativePath,
      props.contents,
      props.revision,
      sourceIdentity?.revision,
      compiledRevision,
      descriptor,
      build.snapshot?.state,
      build.snapshot?.rootRelativePath,
      build.snapshot?.pendingRerun,
      status.stale,
    ],
  );

  // External refreshes and freshness hints invalidate answers even without a local edit.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bumps the sync request counter on each persistence snapshot from the subscription
  useEffect(() => {
    if (persistence === null) return;
    let previous = persistence.getSnapshot();
    return persistence.subscribe(() => {
      const next = persistence.getSnapshot();
      if (next === previous) return;
      previous = next;
      syncRequestRef.current += 1;
    });
  }, [persistence]);

  const handlePdfPageChange = (page: number) => {
    pdfPageRef.current = page;
  };

  const handleForwardSync = (position: SourceSyncPosition) => {
    const snapshot = build.snapshot;
    if (
      snapshot === null ||
      descriptor === null ||
      descriptor._tag !== "generated-pdf" ||
      snapshot.state !== "succeeded" ||
      descriptor.bindingStatus !== "current"
    ) {
      setSyncNotice({
        label: gt`Build required`,
        message: gt`Source-to-PDF navigation is available after the current build succeeds.`,
      });
      return;
    }
    const current = persistence?.getSnapshot();
    if (current?.pending) {
      setSyncNotice(unsavedSyncNotice());
      return;
    }
    if (
      !pdfMatchesBuffer ||
      sourceIdentity === null ||
      status.stale ||
      snapshot.pendingRerun ||
      (current !== undefined &&
        (current.baselineRevision !== compiledRevision ||
          current.draftSource !== sourceIdentity.source ||
          current.reading ||
          current.currentMissing ||
          current.error !== null ||
          current.conflict !== null ||
          current.editingBlocked))
    ) {
      setSyncNotice({
        label: gt`Build required`,
        message: gt`This source revision has not been compiled into the displayed PDF.`,
      });
      return;
    }
    const issued = syncRequestRef.current + 1;
    syncRequestRef.current = issued;
    setSyncNotice(null);
    void requestLatexForwardSync(props.environmentId, {
      workspaceRoot: props.cwd,
      rootRelativePath: snapshot.rootRelativePath,
      artifactId: descriptor.artifactId,
      revisionId: descriptor.revisionId,
      sourceRelativePath: props.relativePath,
      sourceRevision: sourceIdentity.revision,
      line: position.line,
      column: position.column,
      ...(pdfPageRef.current === null ? {} : { pageHint: pdfPageRef.current }),
    })
      .then((result) => {
        if (syncRequestRef.current !== issued) return;
        if (result._tag === "unavailable") {
          setSyncNotice({ label: syncUnavailableLabel(result.reason), message: result.message });
          return;
        }
        setForwardSyncTarget({
          requestId: issued,
          page: result.page,
          x: result.x,
          y: result.y,
        });
      })
      .catch((error: unknown) => {
        if (syncRequestRef.current !== issued) return;
        setSyncNotice({
          label: gt`Navigation failed`,
          message: error instanceof Error ? error.message : gt`SyncTeX navigation failed.`,
        });
      });
  };

  const inverseSyncEnabled = mode === "split" && splitPreview === "pdf";
  const inverseSyncEnabledRef = useRef(inverseSyncEnabled);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring inverse-sync enablement for the sync handler to read
  useLayoutEffect(() => {
    inverseSyncEnabledRef.current = inverseSyncEnabled;
  }, [inverseSyncEnabled]);
  const handleInverseSync = (point: PdfInverseSyncPoint, selectedText?: string) => {
    if (!inverseSyncEnabledRef.current) return;
    const snapshot = build.snapshot;
    if (
      snapshot === null ||
      descriptor === null ||
      descriptor._tag !== "generated-pdf" ||
      snapshot.state !== "succeeded" ||
      descriptor.bindingStatus !== "current" ||
      status.stale ||
      snapshot.pendingRerun
    ) {
      setSyncNotice({
        label: gt`Build required`,
        message: gt`PDF-to-source navigation is available after the current build succeeds.`,
      });
      return;
    }
    const issued = syncRequestRef.current + 1;
    syncRequestRef.current = issued;
    setSyncNotice(null);
    const targetSnapshots = new Map(
      Object.keys(snapshot.visualSourceRevisions ?? {}).map(
        (relativePath) =>
          [
            relativePath,
            markdownPersistenceRegistry.getTargetSnapshot({
              environmentId: props.environmentId,
              cwd: props.cwd,
              relativePath,
            }),
          ] as const,
      ),
    );
    void requestLatexInverseSync(props.environmentId, {
      workspaceRoot: props.cwd,
      rootRelativePath: snapshot.rootRelativePath,
      artifactId: descriptor.artifactId,
      revisionId: descriptor.revisionId,
      page: point.page,
      x: point.x,
      y: point.y,
    })
      .then((result) => {
        if (syncRequestRef.current !== issued || !inverseSyncEnabledRef.current) return;
        if (result._tag === "unavailable") {
          setSyncNotice({ label: syncUnavailableLabel(result.reason), message: result.message });
          return;
        }
        const target = markdownPersistenceRegistry.getTargetSnapshot({
          environmentId: props.environmentId,
          cwd: props.cwd,
          relativePath: result.relativePath,
        });
        const targetInputPending = markdownPersistenceRegistry
          .getSnapshot()
          .some(
            (entry) =>
              entry.environmentId === props.environmentId &&
              entry.cwd === props.cwd &&
              entry.relativePath === result.relativePath &&
              entry.pending,
          );
        if (
          result.sourceRevision !== snapshot.visualSourceRevisions?.[result.relativePath] ||
          targetInputPending ||
          (target !== null &&
            (target.pending ||
              target.reading ||
              target.currentMissing ||
              target.error !== null ||
              target.conflict !== null ||
              target.editingBlocked ||
              target.baselineRevision !== result.sourceRevision ||
              target.draftSource !== target.baselineSource))
        ) {
          setSyncNotice({
            label: gt`Build required`,
            message: gt`The matching source has changed since this PDF was compiled.`,
          });
          return;
        }
        if (target !== targetSnapshots.get(result.relativePath)) return;
        visualSourceRequest.current += 1;
        setVisualSourceReveal({
          path: result.relativePath,
          line: result.line,
          column: result.column,
          ...(selectedText === undefined ? {} : { selectedText }),
          rootRelativePath: snapshot.rootRelativePath,
          requestId: visualSourceRequest.current,
          sourceRevision: result.sourceRevision,
        });
      })
      .catch((error: unknown) => {
        if (syncRequestRef.current !== issued || !inverseSyncEnabledRef.current) return;
        setSyncNotice({
          label: gt`Navigation failed`,
          message: error instanceof Error ? error.message : gt`SyncTeX navigation failed.`,
        });
      });
  };
  const inverseSync = useStableCallback(handleInverseSync);
  const pdfPageChange = useStableCallback(handlePdfPageChange);
  const syncNavigation: PdfSyncNavigation | undefined =
    descriptor?._tag === "generated-pdf"
      ? {
          forwardTarget: forwardSyncTarget,
          ...(inverseSyncEnabled ? { onInverseSearch: inverseSync } : {}),
          onPageChange: pdfPageChange,
        }
      : undefined;
  // Keyed by artifact, never by revision: a rebuild of the same document swaps
  // the reader's asset URL, and the reader keeps page and zoom across that.
  const readerKey =
    descriptor === null
      ? null
      : descriptor._tag === "generated-pdf"
        ? descriptor.artifactId
        : descriptor.logicalDocumentKey;
  const compiledFrom = latexCompiledFromPath(build.snapshot?.rootRelativePath, props.relativePath);
  const showEditor = mode === "source" || mode === "split";
  const activePreview = mode === "split" ? splitPreview : mode === "source" ? null : mode;
  const [inkPath] = useState(() => (inkAllowed(props.relativePath) ? props.relativePath : null));
  const [standardVisual, setStandardVisual] = useState(false);
  const switchToStandardVisual = useStableCallback(() => setStandardVisual(true));
  const showVisual = activePreview === "visual";
  const inkEnabled = inkPath === props.relativePath && !standardVisual;
  // Saving a literal edit refreshes resolution. Keep undo available only for
  // the exact accepted binding while the established root still matches.
  const inkRootReady =
    resolvedRootRelativePath === props.relativePath &&
    (!resolution.pending ||
      (persistence !== null && inkReceipt.get(persistence) === currentBinding));
  // This only selects the project reader. The existing assembler resolves files
  // and verifies completeness before exposing the joined snapshot.
  const inkProject =
    inkEnabled &&
    ((resolvedRootRelativePath !== null && resolvedRootRelativePath !== props.relativePath) ||
      INCLUDE_PATTERN.test(workingSource) ||
      UNFOLLOWED.test(workingSource));
  const openingKey = showVisual ? (documentId ?? visualDraftKey) : null;
  const visualOpening = useRef<VisualOpeningObservation | null>(null);
  const timing = useRef<ReturnType<typeof observeVisualTiming>>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scope local Dev timing to this visible standard Visual session
  useLayoutEffect(() => {
    if (!import.meta.env.DEV || openingKey === null || inkEnabled) return;
    const session = observeVisualTiming(document);
    timing.current = session;
    return () => {
      session?.stop();
      timing.current = null;
    };
  }, [openingKey, inkEnabled]);
  const selectMode = (next: ScientLatexPreviewMode) => {
    const reportSourceFallback =
      next === "source" ? visualOpening.current?.reportSourceFallback : undefined;
    finishVisualEditingRef.current?.();
    setPreferredMode(next);
    setHandledRevealRequestId(revealRequestId);
    persist(LATEX_PREVIEW_MODE_STORAGE_KEY, next, Schema.String);
    if (next === "pdf" || next === "visual") {
      setSplitPreview(next);
      persist(LATEX_SPLIT_PREVIEW_STORAGE_KEY, next, Schema.String);
    }
    reportSourceFallback?.();
  };

  useScientAnalyticsView(
    showVisual ? { name: "feature.viewed", properties: { feature: "latex-visual" } } : null,
    props.environmentId,
  );
  const showRightPane = activePreview !== null;
  // Keep Visual's save sessions alive when hidden; only the chosen preview is visible.
  const [visualOpened, setVisualOpened] = useState(showVisual);
  if (showVisual && !visualOpened) setVisualOpened(true);

  // Once the root has participated in Visual history, a temporarily missing
  // projection must not resurrect an older native branch. Linked edits
  // participate only with a verified single-owner physical receipt.
  const sharedSource = visualOpened ? sourceSession : undefined;
  const historyState = useSyncExternalStore(sharedSource?.subscribeHistory ?? noSubscription, () =>
    sharedSource?.historyState(),
  );
  const nativeHistoryGeneration = historyState?.generation ?? 0;

  const saveVisualProject = useRef<(() => Promise<boolean>) | null>(null);
  const registerSaveVisualProject = useStableCallback((save: (() => Promise<boolean>) | null) => {
    saveVisualProject.current = save;
  });
  const registerFinishVisualEditing = useStableCallback((finish: FinishLatexEditing | null) => {
    finishVisualEditingRef.current = finish;
  });
  const registerBackgroundVisualCommit = useStableCallback(
    (commit: LatexBackgroundCommit | null) => {
      backgroundVisualCommitRef.current = commit;
    },
  );
  const pendingDraftPaint = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the scheduled draft paint callback when the surface unmounts
  useLayoutEffect(() => () => pendingDraftPaint.current?.(), []);
  const reportDraft = useStableCallback((pending: boolean, ordinaryTyping = false) => {
    // The input registry and command guards must see the draft immediately.
    // Only the first prose keystroke can defer the header notification. A
    // publication, refusal or different editor supersedes it synchronously.
    localVisualDraftRef.current = pending;
    pendingDraftPaint.current?.();
    pendingDraftPaint.current = null;
    if (ordinaryTyping && pending) {
      pendingDraftPaint.current = afterEditorPaint(() => {
        pendingDraftPaint.current = null;
        setHasLocalVisualDraft(localVisualDraftRef.current);
      });
    } else setHasLocalVisualDraft(pending);
  });
  // Changing the callback unregisters and re-registers the pending draft
  // in a layout effect, synchronously updating this surface twice.
  const reportLocalVisualDraft = reportDraft;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this document input with the latex inputs registry until unmount
  useLayoutEffect(
    () =>
      latexDocumentInputs.register({
        target: {
          environmentId: props.environmentId,
          cwd: props.cwd,
          relativePath: props.relativePath,
        },
        root: target?.relativePath ?? openRootRelativePath ?? props.relativePath,
        finish: () => finishVisualEditingRef.current?.("save") ?? !localVisualDraftRef.current,
        pending: () => localVisualDraftRef.current,
        // Without a mounted Visual editor, only its reported draft remains.
        inspect: (): LatexInputState =>
          backgroundVisualCommitRef.current?.inspect() ??
          (localVisualDraftRef.current ? "unconverted" : "clean"),
        commit: (): LatexInputState =>
          backgroundVisualCommitRef.current?.commit() ??
          (localVisualDraftRef.current ? "unconverted" : "clean"),
      }),
    [
      props.environmentId,
      props.cwd,
      props.relativePath,
      target?.relativePath,
      openRootRelativePath,
    ],
  );
  // Builds and exports being prepared: their files are named by the old path.
  const preparing = useRef(0);
  const pdfVisible = activePreview === "pdf";
  const compilerState = useLatexDocumentCompiler({
    target,
    selectedPath: props.relativePath,
    selectedSource: workingSource,
    refreshKey: build.toolchain?.probedAtEpochMs ?? null,
    offline: status.offline,
    report: build.toolchainReport ?? null,
  });
  const selectedCompiler =
    compilerState.source === null ? null : declaredLatexCompiler(compilerState.source);
  const compilerUnavailable =
    !status.offline &&
    selectedCompiler !== null &&
    isLatexCompilerUnavailable(compilerState.report, selectedCompiler);
  const buildBlocked = props.truncated || sourceNeedsAttention || visualProjectState.error !== null;
  const [changingCompiler, setChangingCompiler] = useState(false);
  const compilerEditBlocked =
    props.truncated ||
    sourceRecovery.blocked ||
    sourceNeedsAttention ||
    visualProjectState.error !== null;
  const compilerOwner = useRef({ target, persistence, blocked: compilerEditBlocked });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the compiler owner, cleared to blocked on unmount
  useLayoutEffect(() => {
    compilerOwner.current = { target, persistence, blocked: compilerEditBlocked };
    return () => {
      compilerOwner.current = { target: null, persistence: null, blocked: true };
    };
  }, [target, persistence, compilerEditBlocked]);
  const ownsDocument = () => {
    const current = compilerOwner.current;
    return (
      target !== null &&
      current.target?.environmentId === target.environmentId &&
      current.target.cwd === target.cwd &&
      current.target.relativePath === target.relativePath &&
      current.persistence === persistence
    );
  };
  const prepareDocument = async () => {
    if (!target || props.truncated) return null;
    preparing.current += 1;
    const result = await prepareLatexDocument(
      target,
      persistence ? { selected: persistence } : {},
    ).finally(() => {
      preparing.current -= 1;
    });
    if (!ownsDocument()) return null;
    if (!result.ok) {
      setSyncNotice({ label: gt`Document not ready`, message: result.message });
      return null;
    }
    setSyncNotice(null);
    return { ...result, isCurrent: () => ownsDocument() && result.isCurrent() };
  };
  const buildRequestInFlight = useRef(false);
  const saveAndBuild = async (reprobe = false, compile = true) => {
    if (buildRequestInFlight.current || buildBlocked) return;
    buildRequestInFlight.current = true;
    await settleAfter(
      async () => {
        const prepared = await prepareDocument();
        if (prepared?.isCurrent() && compile && !compilerUnavailable && target !== null)
          requestLatexRebuild(target, { reprobeToolchain: reprobe });
      },
      () => {
        buildRequestInFlight.current = false;
      },
    );
  };
  const installBuildIntent = useRef<{
    target: LatexBuildTarget;
    persistence: typeof persistence;
    selectedPath: string;
    selectedSource: string;
    rootSource: string | null;
    editVersion: number | null;
    lastEditAt: number;
  } | null>(null);
  const handleInstallToolchain = () => {
    if (
      target === null ||
      !build.canInstallManaged ||
      status.offline ||
      status.busy ||
      compilerEditBlocked ||
      renaming ||
      buildRequestInFlight.current
    )
      return;
    // Only this explicit document action authorizes a build after installation.
    installBuildIntent.current = {
      target,
      persistence,
      selectedPath: props.relativePath,
      selectedSource: workingSource,
      rootSource: compilerState.source,
      editVersion: persistence?.getSnapshot().editVersion ?? null,
      lastEditAt,
    };
    requestManagedLatexInstall(target);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes the install-build intent ref once the compiler state matches it
  useEffect(() => {
    const intent = installBuildIntent.current;
    if (intent === null) return;
    if (
      intent.target !== target ||
      intent.persistence !== persistence ||
      intent.selectedPath !== props.relativePath
    ) {
      installBuildIntent.current = null;
      return;
    }
    if (
      intent.selectedSource !== workingSource ||
      intent.rootSource !== compilerState.source ||
      intent.editVersion !== (persistence?.getSnapshot().editVersion ?? null) ||
      intent.lastEditAt !== lastEditAt ||
      compilerEditBlocked ||
      renaming
    ) {
      installBuildIntent.current = null;
      setSyncNotice({
        label: m(msg("Rebuild required")),
        message: m(
          msg(
            "The document changed or needs attention. Review it, then choose Rebuild PDF after installation.",
          ),
        ),
      });
      return;
    }
    if (build.installRequesting || isActiveLatexInstall(build.managedInstall)) return;
    if (build.error !== null || build.managedInstall?.state === "failed") {
      installBuildIntent.current = null;
      return;
    }
    if (build.managedInstall?.state !== "ready" || status.offline || status.busy) return;
    // Completion is not proof that this document's compiler can run.
    if (!compilerState.report?.kind || compilerUnavailable) return;
    installBuildIntent.current = null;
    void saveAndBuild();
  }, [
    target,
    persistence,
    props.relativePath,
    workingSource,
    compilerState.source,
    compilerState.report,
    compilerUnavailable,
    lastEditAt,
    compilerEditBlocked,
    renaming,
    build.installRequesting,
    build.managedInstall,
    build.error,
    status.offline,
    status.busy,
    saveAndBuild,
  ]);
  const changeCompiler = async (compiler: LatexCompilerChoice) => {
    if (!target || !persistence || buildRequestInFlight.current || status.busy || status.offline)
      return;
    if (compiler !== "automatic" && isLatexCompilerUnavailable(compilerState.report, compiler))
      return;
    buildRequestInFlight.current = true;
    preparing.current += 1;
    setChangingCompiler(true);
    const change = async () => {
      try {
        const result = await changeLatexDocumentCompiler({
          target,
          lease: persistence,
          compiler,
          prepare: prepareDocument,
          blocked: () => compilerOwner.current.blocked,
          isActive: ownsDocument,
        });
        if (!result.ok) setSyncNotice({ label: gt`Compiler not changed`, message: result.message });
        else requestLatexRebuild(target, { reprobeToolchain: true });
      } catch (error) {
        setSyncNotice({
          label: gt`Compiler not changed`,
          message: error instanceof Error ? error.message : gt`Could not save the compiler change.`,
        });
      }
    };
    await settleAfter(change, () => {
      preparing.current -= 1;
      buildRequestInFlight.current = false;
      setChangingCompiler(false);
    });
  };
  const compilerControlProps = {
    source: compilerState.source,
    report: compilerState.report,
    capabilityError: compilerState.capabilityError,
    offline: status.offline,
    busy: changingCompiler || status.busy,
    rootPath: target?.relativePath ?? null,
    blockedReason:
      target === null
        ? gt`Resolve the document root before choosing its compiler.`
        : target.relativePath !== props.relativePath
          ? gt`The compiler belongs to the root document. Open it to change the compiler.`
          : props.truncated || persistence === null
            ? gt`This source is read-only; its compiler cannot be changed here.`
            : compilerEditBlocked
              ? gt`Resolve recovery or the document's save notice before changing its compiler.`
              : compilerState.sourceError,
    onChange: (compiler: LatexCompilerChoice) => {
      void changeCompiler(compiler);
    },
    onOpenRoot:
      target !== null && target.relativePath !== props.relativePath
        ? () =>
            onOpenFileSource(target.relativePath, undefined, {
              latexRootRelativePath: target.relativePath,
            })
        : null,
  };
  const requestAutoBuild = () => {
    void saveAndBuild();
  };
  const autoBuild: Parameters<typeof useLatexAutoBuild>[0] = {
    mode: compilationMode,
    documentKey: `${props.environmentId}\0${props.cwd}\0${target?.relativePath ?? props.relativePath}`,
    visible: pdfVisible,
    needsBuild:
      status.stale || descriptor === null || (sourceIdentity !== null && !pdfMatchesBuffer),
    blocked:
      !target ||
      !status.canRebuild ||
      buildBlocked ||
      compilerUnavailable ||
      sourcePending ||
      visualProjectState.pending,
    busy: status.busy,
    toolchainReady: !!build.toolchain?.kind,
    sourceKey: JSON.stringify([
      props.revision,
      workingSnapshot?.editVersion,
      workingSnapshot?.baselineRevision,
      lastEditAt,
      visualProjectState.sourceKey,
    ]),
    inputPending: () => localVisualDraftRef.current,
    requestBuild: requestAutoBuild,
  };
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the save shortcut claim and keydown listener on the surface DOM node until unmount
  useEffect(() => {
    const host = surfaceRef.current;
    if (!host) return;
    const ownsSave = (event: KeyboardEvent) =>
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "s" &&
      host.contains(document.activeElement);
    const releaseClaim = registerShortcutClaim(host, ownsSave);
    const save = (event: KeyboardEvent) => {
      if (!ownsSave(event)) return;
      event.preventDefault();
      event.stopPropagation();
      // Visual input can still be in a field or in the typing queue. Publish
      // it before flushing the selected file and any edited chapter owners.
      const saveFiles = async () => {
        if (!(finishVisualEditingRef.current?.("save") ?? !localVisualDraftRef.current)) {
          setSyncNotice({
            label: gt`Edit pending`,
            message: gt`Finish the current edit before saving. Your draft is still here.`,
          });
          return;
        }
        const saved = await Promise.all([
          persistence?.flushNow() ?? true,
          saveVisualProject.current?.() ?? true,
        ]);
        if (!saved.every(Boolean)) {
          setSyncNotice({
            label: gt`Save incomplete`,
            message: gt`Check the file status and any conflicts, then save again.`,
          });
          return;
        }
        setSyncNotice(null);
        await saveAndBuild(false, compilationMode !== "manual" && !!build.toolchain?.kind);
      };
      void saveFiles().catch(() => {
        setSyncNotice({
          label: gt`Could not confirm save`,
          message: gt`Check the file status before closing this document.`,
        });
      });
    };
    window.addEventListener("keydown", save, true);
    return () => {
      releaseClaim();
      window.removeEventListener("keydown", save, true);
    };
  }, [saveAndBuild, persistence, compilationMode, build.toolchain?.kind, gt]);

  // Every mode with a right-hand pane: PDF, Visual, and Split's PDF or Visual.
  const mergesReaderBar = showRightPane;
  const splitPreviewSwitch =
    mode === "split" ? (
      <div
        className="scient-latex-modes scient-latex-split-modes"
        role="group"
        aria-label={gt`Split right pane view`}
      >
        {LATEX_SPLIT_PREVIEWS.map((candidate) => (
          <button
            key={candidate}
            type="button"
            className="scient-latex-mode-button"
            aria-pressed={splitPreview === candidate}
            onClick={(event) => {
              // The switch is drawn with the pane it replaces; keep the place.
              switchKeepsFocus.current =
                event.currentTarget === document.activeElement ? SPLIT_SWITCH : null;
              selectSplitPreview(candidate);
            }}
          >
            {messages(LATEX_PREVIEW_MODE_LABELS[candidate])}
          </button>
        ))}
      </div>
    ) : null;
  const readerHosted = mergesReaderBar && hostedReaders > 0;
  // The header row hides controls only when it runs out of room, one at a
  // time in this order, and shows them again as soon as they fit.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the header row DOM node fit until unmount
  useLayoutEffect(() => {
    if (!headerRow) return;
    return observeLatexHeaderFit(headerRow, HEADER_FIT_STEPS);
  }, [headerRow]);
  // Changing the view, or Split's right pane, redraws the switch that had
  // focus. Give focus to the same switch once it is back in the row.
  const restoreSwitchFocus = useEffectEvent((..._changes: readonly unknown[]) => {
    const kept = switchKeepsFocus.current;
    if (kept === null) return;
    const current = surfaceRef.current?.querySelector<HTMLElement>(`${kept} [aria-pressed="true"]`);
    if (!current) return;
    switchKeepsFocus.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) current.focus();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores DOM focus to the pressed switch after the header row redraws
  useEffect(
    () => restoreSwitchFocus(mode, splitPreview, readerHosted, hostedReaders, readerSlot),
    [mode, splitPreview, readerHosted, hostedReaders, readerSlot],
  );
  const buildButton = (
    <ScientTooltip
      content={
        status.canCancel
          ? gt`Cancel PDF build`
          : status.busy
            ? status.label
            : status.state === "failed"
              ? gt`Build failed. Rebuild PDF or open the log.`
              : gt`Save and rebuild the PDF`
      }
    >
      <button
        type="button"
        className="scient-latex-action scient-latex-build-action"
        aria-label={status.canCancel ? gt`Cancel PDF build` : gt`Rebuild PDF`}
        disabled={
          target === null ||
          (!status.canCancel && (!status.canRebuild || buildBlocked || compilerUnavailable))
        }
        onClick={() => {
          if (status.canCancel && target) cancelLatexBuild(target);
          else void saveAndBuild(true);
        }}
      >
        {status.canCancel ? (
          <X className="size-3.5" aria-hidden="true" />
        ) : status.busy ? (
          <LoaderCircle className="size-3.5" aria-hidden="true" />
        ) : status.state === "failed" ? (
          <CircleAlert className="size-3.5" aria-hidden="true" />
        ) : (
          <RotateCw className="size-3.5" aria-hidden="true" />
        )}
        <span>{status.canCancel ? gt`Cancel` : status.busy ? gt`Building…` : gt`Rebuild`}</span>
      </button>
    </ScientTooltip>
  );
  // Export: in the header's More, or in the Visual editor's Document menu.
  const wordExportDisabled =
    target === null || sourcePending || visualProjectState.pending || buildBlocked;
  const pdfExportDisabled =
    descriptor === null ||
    !pdfMatchesBuffer ||
    status.stale ||
    status.busy ||
    sourcePending ||
    visualProjectState.pending ||
    buildBlocked ||
    exportingPdf;
  const exportPdf = () => {
    if (
      localVisualDraftRef.current ||
      !descriptor ||
      !pdfMatchesBuffer ||
      status.stale ||
      exportingPdf
    )
      return;
    setExportingPdf(true);
    setSyncNotice(null);
    void (async () => {
      const prepared = await prepareDocument();
      if (!prepared?.isCurrent() || !target) return;
      const snapshot = await readLatexBuildStatus(target.environmentId, {
        workspaceRoot: target.cwd,
        relativePath: target.relativePath,
      });
      if (!prepared.isCurrent()) return;
      const fresh = latexStatusStripModel({ ...build, snapshot }, props.cwd, messages);
      // The compiler can skip literal includes. Require proof for the root and
      // open file, then compare every prepared source the recorder actually saw.
      const recorded = snapshot?.visualSourceRevisions;
      if (
        !snapshot?.descriptor ||
        snapshot.state !== "succeeded" ||
        snapshot.rootRelativePath !== target.relativePath ||
        fresh.stale ||
        fresh.busy ||
        !recorded?.[target.relativePath] ||
        !recorded[props.relativePath] ||
        [...prepared.revisions].some(
          ([path, revision]) => Object.hasOwn(recorded, path) && recorded[path] !== revision,
        )
      ) {
        setSyncNotice({
          label: gt`Rebuild needed`,
          message: gt`Rebuild the PDF before exporting the current document.`,
        });
        return;
      }
      await savePdfCopy(snapshot.descriptor);
    })()
      .catch((error: unknown) =>
        setSyncNotice({
          label: gt`Export failed`,
          message: error instanceof Error ? error.message : gt`Could not save the PDF copy.`,
        }),
      )
      .finally(() => setExportingPdf(false));
  };
  const exportWord = () => {
    if (!localVisualDraftRef.current) setWordExportOpen(true);
  };
  // A clean physical lease does not imply a clean surface. A refused edit
  // may never reach that lease, and recovery can outlive the pending write.
  const [visualProtection, setVisualProtection] = useState<
    "memory" | "conflict" | "recovery" | null
  >(null);
  const issue = props.truncated
    ? "partial"
    : sourceRecovery.storageFailed || visualProtection === "memory"
      ? "memory"
      : workingSnapshot?.conflict || visualProtection === "conflict"
        ? "conflict"
        : visualProtection === "recovery" || sourceRecovery.recovery
          ? "recovery"
          : workingSnapshot?.error || visualProjectState.error
            ? "failure"
            : null;
  const pending =
    visualProjectState.pending ||
    sourcePending ||
    (!!workingSnapshot && workingSnapshot.draftSource !== workingSnapshot.baselineSource);
  const renameIncludedBy =
    resolvedRootRelativePath !== null && resolvedRootRelativePath !== props.relativePath
      ? resolvedRootRelativePath
      : null;
  // Recovered work is kept under this file's name: decide on it first.
  const renameBlocked = visualProjectState.pending || sourceRecovery.recovery !== null;
  const renameMovable =
    !renameBlocked &&
    manualRootSelection === null &&
    // A save refreshes the resolution; until it answers, the last one for this
    // same file stands (includes are checked in the source below).
    resolution.result?._tag === "resolved" &&
    resolution.result.sourceRelativePath === props.relativePath &&
    resolution.result.complete &&
    resolution.result.reason === "self-document" &&
    resolution.result.rootRelativePath === props.relativePath &&
    resolution.result.candidates.every(
      (candidate) => candidate.rootRelativePath === props.relativePath,
    ) &&
    !/\\(?:input|include|subfile|subimport|import)\b/u.test(props.contents) &&
    // Never built, and nothing on its way: a PDF, its SyncTeX and its build
    // directory belong to the old name.
    !build.requesting &&
    !build.installRequesting &&
    build.managedInstall === null &&
    (build.snapshot === null ||
      (build.snapshot.state === "idle" && build.snapshot.descriptor === null));
  // An in-place rename waits while Visual holds unsaved input, or a build,
  // export or toolchain installation is being prepared or requested.
  const renameReady = useRef(!renameBlocked);
  // Completed builds stay under the old name and are reopened, rather than
  // followed in place. Only work still in flight blocks namespace admission.
  const buildBusy =
    build.requesting ||
    build.installRequesting ||
    build.managedInstall !== null ||
    build.snapshot?.state === "queued" ||
    build.snapshot?.state === "running" ||
    build.snapshot?.state === "publishing" ||
    build.snapshot?.pendingRerun === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this document with the rename participant registry until unmount
  useEffect(
    () =>
      documentId === null
        ? undefined
        : registerRenameParticipant(documentId, {
            readyToMove: () =>
              !localVisualDraftRef.current &&
              renameReady.current &&
              preparing.current === 0 &&
              !buildRequestInFlight.current,
          }),
    [documentId],
  );
  const exportMenu = (plain: boolean) => (
    <VisualDraft.Consumer>
      {(draft) => (
        <DocumentExportMenuItems
          plain={plain}
          onWordExport={exportWord}
          wordDisabled={draft || wordExportDisabled}
          pdfLabel={exportingPdf ? gt`Exporting…` : "PDF"}
          pdfDisabled={draft || pdfExportDisabled}
          pdfUnavailableReason={gt`Rebuild PDF to export the current document.`}
          onPdfExport={exportPdf}
        />
      )}
    </VisualDraft.Consumer>
  );
  const exportItems = exportMenu(false);
  const documentMenuItems = (withDocumentCommands = true) => (
    <>
      {withDocumentCommands ? <LatexCompilerMenu {...compilerControlProps} /> : null}
      {mode === "split" ? (
        // Here only while the row has no room for its PDF/Visual switch.
        <IfRowHidden selector=".scient-latex-split-modes">
          {LATEX_SPLIT_PREVIEWS.map((candidate) => (
            <DockCommandItem key={candidate} onClick={() => selectSplitPreview(candidate)}>
              {gt`Split preview: ${{ mode: messages(LATEX_PREVIEW_MODE_LABELS[candidate]) }}`}
            </DockCommandItem>
          ))}
        </IfRowHidden>
      ) : null}
      {diagnostics.length > 0 || status.state === "failed" ? (
        // The counts in the row open the same card.
        <IfRowHidden selector="[data-diagnostics-toggle]">
          <DockCommandItem onClick={() => setDiagnosticsOpen(true)}>
            <CircleAlert /> <T>Build messages</T>
          </DockCommandItem>
        </IfRowHidden>
      ) : null}
      {withDocumentCommands ? exportItems : null}
      {withDocumentCommands ? (
        <DockCommandItem onClick={() => setReferenceCheckOpen(true)}>
          <T>Check references</T>
        </DockCommandItem>
      ) : null}
      {withDocumentCommands ? <TemplateItem name="templateActions" /> : null}
      {withDocumentCommands ? <PanelTabNewWindowItem separated /> : null}
    </>
  );
  // The view switch and the build status. With reader controls in the row they
  // follow the zoom, so the sidebar, page and zoom controls start the row.
  const viewSwitch = (
    <div className="scient-latex-modes" role="group" aria-label={gt`Document view`}>
      {LATEX_PREVIEW_MODES.map((candidate) => (
        <button
          key={candidate}
          type="button"
          className="scient-latex-mode-button"
          aria-pressed={mode === candidate}
          onClick={(event) => {
            // The switch is drawn with the pane it replaces; keep the place.
            switchKeepsFocus.current =
              event.currentTarget === document.activeElement ? VIEW_SWITCH : null;
            selectMode(candidate);
          }}
        >
          {messages(LATEX_PREVIEW_MODE_LABELS[candidate])}
        </button>
      ))}
    </div>
  );
  const diagnosticChip = (className: string, Icon: typeof CircleAlert, label: string) => (
    <button
      type="button"
      className={`scient-latex-chip ${className}`}
      aria-label={label}
      aria-expanded={diagnosticsOpen}
      data-diagnostics-toggle=""
      onClick={() => setDiagnosticsOpen((open) => !open)}
    >
      <Icon className="scient-latex-chip-icon" aria-hidden="true" />
      <span className="scient-latex-chip-text">{label}</span>
    </button>
  );
  const statusStrip = (
    <div className="scient-latex-status">
      {target === null ? (
        <>
          <span className="scient-latex-status-label">
            {resolution.pending
              ? gt`Finding document`
              : resolution.result?._tag === "ambiguous" ||
                  (resolution.result?._tag === "unresolved" &&
                    resolution.result.candidates.length > 0)
                ? gt`Choose the document to compile`
                : (resolution.error ?? gt`No compiling document found`)}
          </span>
          {resolution.error && !resolution.pending ? (
            <button type="button" className="scient-latex-action" onClick={resolution.retry}>
              <span className="scient-latex-chip-text">
                <T>Retry</T>
              </span>
            </button>
          ) : null}
        </>
      ) : status.toolchainMissing ? (
        <ScientTooltip content={messages(LATEX_TOOLCHAIN_MISSING_HINT)}>
          <span
            className={cn(
              "scient-latex-status-label",
              status.state === "failed" ? "text-destructive" : undefined,
            )}
          >
            {status.label}
          </span>
        </ScientTooltip>
      ) : status.offline ? (
        <span className="scient-latex-status-label">
          <T>Build status unavailable</T>
        </span>
      ) : status.busy ? (
        <span className="scient-latex-status-label" role="status">
          {descriptor !== null ? gt`${{ status: status.label }} · Previous PDF` : status.label}
        </span>
      ) : overleafConflicts > 0 ? (
        <span
          className="scient-latex-status-label text-warning-foreground"
          role="status"
          data-overleaf-conflicts={overleafConflicts}
        >
          {gt`${plural({ count: overleafConflicts }, { "=1": "This file has 1 Overleaf conflict to settle", other: part`This file has ${{ count: overleafConflicts }} Overleaf conflicts to settle` })}`}
        </span>
      ) : status.state === "failed" ? (
        <ScientTooltip
          content={
            status.firstDiagnosticLine ?? build.snapshot?.failureSummary ?? gt`Open the build log`
          }
        >
          <button
            type="button"
            className="scient-latex-action"
            data-diagnostics-toggle=""
            aria-label={gt`Build failed · View details`}
            onClick={() => setDiagnosticsOpen((open) => !open)}
          >
            <CircleAlert className="scient-latex-chip-icon" aria-hidden="true" />
            <span className="scient-latex-chip-text">
              <T>Build failed · View details</T>
            </span>
          </button>
        </ScientTooltip>
      ) : descriptor?._tag === "generated-pdf" ? (
        <VisualDraft.Consumer>
          {(draft) =>
            status.stale ||
            sourcePending ||
            visualProjectState.pending ||
            draft ||
            compiledRevision === undefined ||
            (sourceIdentity !== null && sourceIdentity.revision !== compiledRevision) ? (
              <ScientTooltip
                content={
                  status.staleReason ??
                  gt`Save and rebuild to update the PDF from the current source.`
                }
              >
                <span className="scient-latex-status-label" role="status">
                  <T>Rebuild required</T>
                </span>
              </ScientTooltip>
            ) : sourceIdentity === null ? (
              <span className="scient-latex-status-label" role="status">
                <T>Checking PDF source</T>
              </span>
            ) : null
          }
        </VisualDraft.Consumer>
      ) : null}
      {target === null &&
      (resolution.result?._tag === "ambiguous" || resolution.result?._tag === "unresolved") &&
      resolution.result.candidates.length > 0 ? (
        <LatexSelect
          aria-label={gt`Choose LaTeX document to compile`}
          value=""
          onValueChange={(value) => {
            if (value !== "") {
              setManualRootSelection({
                environmentId: props.environmentId,
                workspaceRoot: props.cwd,
                sourceRelativePath: props.relativePath,
                carriedRootRelativePath: props.latexRootRelativePath,
                selectedRootRelativePath: value,
              });
            }
          }}
          size="compact"
          options={[
            { value: "", label: gt`Choose document…`, disabled: true },
            ...resolution.result.candidates.map((candidate) => ({
              value: candidate.rootRelativePath,
              label: candidate.rootRelativePath,
            })),
          ]}
        />
      ) : null}
      {compiledFrom === null ? null : (
        <ScientTooltip
          content={gt`This file is part of ${{ root: compiledFrom }}, which is what Scient compiles.`}
        >
          <span className="scient-latex-chip">
            <T>
              Compiled from <Var>{compiledFrom}</Var>
            </T>
          </span>
        </ScientTooltip>
      )}
      <LatexResultsStatus
        key={resultFileScope}
        environmentId={props.environmentId}
        cwd={props.cwd}
        rootPath={resultsRootPath}
        onDigests={receiveResultFileDigests}
        build={
          build.snapshot?.finishedAtEpochMs == null
            ? null
            : {
                finishedAtEpochMs: build.snapshot.finishedAtEpochMs,
                digests: build.snapshot.visualSourceRevisions,
              }
        }
      />
      {status.errorCount > 0
        ? diagnosticChip(
            "scient-latex-chip-error",
            CircleAlert,
            gt`${plural({ count: status.errorCount }, { one: part`${{ count: status.errorCount }} error`, other: part`${{ count: status.errorCount }} errors` })}`,
          )
        : null}
      {status.warningCount > 0
        ? diagnosticChip(
            "scient-latex-chip-warning",
            TriangleAlert,
            gt`${plural({ count: status.warningCount }, { one: part`${{ count: status.warningCount }} warning`, other: part`${{ count: status.warningCount }} warnings` })}`,
          )
        : null}
      {visualProjectState.error === null ? null : (
        <ScientTooltip content={visualProjectState.error}>
          <span className="scient-latex-chip scient-latex-chip-error">
            <T>Save failed</T>
          </span>
        </ScientTooltip>
      )}
      {syncNotice === null ? null : (
        <ScientTooltip content={syncNotice.message}>
          <span
            className="scient-latex-chip scient-latex-chip-error"
            role="status"
            aria-live="polite"
            aria-label={gt`${{ label: syncNotice.label }}: ${{ message: syncNotice.message }}`}
          >
            {syncNotice.label}
          </span>
        </ScientTooltip>
      )}
    </div>
  );
  const visualSlot = showVisual ? readerSlot : null;
  const visualHost: ReaderBarHost = {
    slot: visualSlot,
    leading: <VisualBarItem name="leading" />,
    afterSearch: <VisualBarItem name="afterSearch" />,
    afterPage: <VisualBarItem name="afterPage" />,
    afterZoom: <div className="scient-latex-before-build" aria-hidden="true" />,
    trailing: <VisualBarItem name="trailing" />,
    moreActions: <VisualBarItem name="moreActions" />,
    documentActions: <VisualBarItem name="documentActions" />,
    onHosted: onReaderHosted,
  };
  const citationSource = props.threadRef ? { ...props.threadRef, cwd: props.cwd } : undefined;
  // Late completions must remain bound to the opening and target that
  // requested them. Only user commands read the latest committed handlers.
  const reportVisualOpen = (result: LatexVisualOpenResult) => {
    const observation = visualOpening.current;
    if (observation && observation.key === openingKey) {
      if (import.meta.env.DEV) timing.current?.finish(result.outcome);
      observation.reportOpen(result);
    }
  };
  const onVisualSaved = () => {
    if (target) notifyLatexBindingChange(target);
  };
  const revealVisualSource = useStableCallback((owner: LatexSourceOwner) => {
    visualSourceRequest.current += 1;
    setVisualSourceReveal({
      path: owner.path,
      from: owner.from,
      to: owner.to,
      source: owner.source,
      precise: owner.precise === true,
      rootRelativePath: owner.rootRelativePath,
      requestId: visualSourceRequest.current,
    });
  });
  const openVisualFile = (path: string, line?: number) =>
    onOpenFileSource(
      path,
      line,
      resolvedRootRelativePath ? { latexRootRelativePath: resolvedRootRelativePath } : undefined,
    );
  const openVisualSource = useStableCallback(() => selectMode("source"));
  const openVisualRoot = useStableCallback((next: "source" | "visual" = "source") => {
    if (!resolvedRootRelativePath || resolvedRootRelativePath === props.relativePath)
      selectMode(next);
    else
      onOpenFileSource(
        resolvedRootRelativePath,
        next === "source" ? 1 : undefined,
        next === "visual" ? { latexPreviewMode: "visual" } : undefined,
      );
  });

  // The Visual editor has a Document menu of its own; Export goes there.
  const readerBarHost = (slot: HTMLElement | null, editor = false): ReaderBarHost => ({
    slot,
    // Status, search and the view switch first; page controls at the end.
    leading: statusStrip,
    afterSearch: viewSwitch,
    afterPage: splitPreviewSwitch,
    // Room between the zoom and Rebuild, which keeps its place at the end.
    afterZoom: <div className="scient-latex-before-build" aria-hidden="true" />,
    trailing: buildButton,
    moreActions: documentMenuItems(!editor),
    ...(editor
      ? {
          documentActions: (
            <>
              <LatexCompilerMenu {...compilerControlProps} plain />
              {exportMenu(true)}
              <TemplateItem name="templateActions" />
              <PanelTabNewWindowItem plain separated />
            </>
          ),
        }
      : {}),
    onHosted: onReaderHosted,
  });
  return (
    <div
      ref={surfaceRef}
      className="scient-latex-surface"
      data-latex-layout={mode}
      dir="ltr"
      lang="en"
      onInput={(event) => {
        // Let controlled fields retain native input before refreshing the surface.
        // A capture-phase refresh can restore their previous value before onChange.
        // A one-line field in the chrome (search, page number) is not an edit
        // of the document.
        if (event.target instanceof HTMLInputElement) return;
        // This input clock only invalidates install-and-build and the PDF
        // scheduler. On save resets its attempts while hidden. Real edits
        // still report pending drafts and version changes independently.
        if (
          installBuildIntent.current ||
          compilationMode === "auto" ||
          (compilationMode === "on-save" && pdfVisible)
        )
          setLastEditAt(Date.now());
      }}
    >
      <LatexFileStatus
        autoBuild={autoBuild}
        downloads={{
          pdf: exportPdf,
          word: exportWord,
          pdfDisabled: pdfExportDisabled,
          wordDisabled: wordExportDisabled,
          pdfUnavailableReason: gt`Rebuild PDF to export the current document.`,
        }}
        rename={{ includedBy: renameIncludedBy, blocked: renameBlocked, movable: renameMovable }}
        renameReadyRef={renameReady}
        buildBusy={buildBusy}
        visualDraftKey={visualDraftKey}
        issue={issue}
        pending={pending}
        onFileProtection={props.onFileProtection}
        onDownloadActions={props.onDownloadActions}
        onRenameContext={props.onRenameContext}
      />
      {openingKey !== null && (
        <VisualOpeningAnalytics
          key={openingKey}
          ref={visualOpening}
          openingKey={openingKey}
          environmentId={props.environmentId}
        />
      )}
      <div
        ref={setHeaderRow}
        className="scient-latex-toolbar"
        data-reader-hosted={readerHosted ? "" : undefined}
        // Visual's More holds only what the row has no room for.
        data-more-when-full={readerHosted && showVisual ? "" : undefined}
      >
        {readerHosted ? null : statusStrip}
        {readerHosted ? null : (
          // Source has no search field; its room is kept so the view switch
          // stays where it is in every view.
          <div className="scient-reader-search scient-latex-search-room" aria-hidden="true" />
        )}
        {readerHosted ? null : viewSwitch}
        <div ref={setReaderSlot} className="scient-latex-reader-slot" hidden={!mergesReaderBar} />
        <div className="scient-latex-actions">
          {readerHosted ? null : splitPreviewSwitch}
          {readerHosted ? null : buildButton}
          {readerHosted ? null : (
            // The same button and menu the reader controls use, so Rebuild and
            // More do not shift when the mode changes.
            <DropdownMenu>
              <DropdownMenuTrigger render={<ReaderButton label={gt`More actions`} />}>
                <Ellipsis />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <ReaderRowContext value={headerRow}>{documentMenuItems()}</ReaderRowContext>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {status.toolchainMissing ||
      compilerUnavailable ||
      build.installRequesting ||
      isActiveLatexInstall(build.managedInstall) ? (
        <LatexToolchainSetupCard
          canInstallManaged={build.canInstallManaged}
          managedInstall={build.managedInstall}
          installRequesting={build.installRequesting}
          toolchainMissing={status.toolchainMissing}
          requiredCompiler={compilerUnavailable ? selectedCompiler : null}
          downloadBytes={compilerState.report?.downloadBytes ?? null}
          unusableToolchain={
            build.toolchain?.unusable?.[0] ?? compilerState.report?.unusable?.[0] ?? null
          }
          disabled={
            status.offline || status.busy || compilerEditBlocked || renaming || target === null
          }
          onInstall={handleInstallToolchain}
        />
      ) : null}

      {(diagnostics.length > 0 || status.state === "failed") && diagnosticsOpen ? (
        // Floats over the document: opening it moves nothing underneath.
        <div className="scient-latex-diagnostics-anchor">
          <div
            ref={diagnosticsCard}
            className="scient-latex-diagnostics"
            role="region"
            aria-label={gt`Build messages`}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return;
              event.preventDefault();
              event.stopPropagation();
              setDiagnosticsOpen(false);
            }}
          >
            {diagnostics.length === 0 ? (
              <p className="scient-latex-diagnostic-message">
                {build.snapshot?.failureSummary ??
                  gt`The build failed without compiler diagnostics. Check the LaTeX toolchain and rebuild.`}
              </p>
            ) : (
              <ul className="scient-latex-diagnostics-list">
                {diagnosticRows.map((row) => (
                  <LatexDiagnosticsRow
                    key={row.key}
                    diagnostic={row.diagnostic}
                    workspaceRoot={props.cwd}
                    onNavigate={(relativePath, line) => {
                      setDiagnosticsOpen(false);
                      onOpenFileSource(
                        relativePath,
                        line,
                        build.snapshot === null
                          ? undefined
                          : { latexRootRelativePath: build.snapshot.rootRelativePath },
                      );
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {persistence && workingSnapshot?.conflict ? (
        <details
          key={JSON.stringify([
            workingSnapshot.editVersion,
            workingSnapshot.conflict.externalRevision,
          ])}
          className="max-h-64 overflow-auto border-b p-2 text-sm"
        >
          <summary>{gt`File changed on disk. Compare versions`}</summary>
          <div className="grid grid-cols-2 gap-2">
            <div>
              {gt`Your draft`}
              <pre className="whitespace-pre-wrap break-all">{workingSnapshot.draftSource}</pre>
            </div>
            <div>
              {gt`On disk`}
              <pre className="whitespace-pre-wrap break-all">
                {workingSnapshot.conflict.externalSource}
              </pre>
            </div>
          </div>
          <VisualDraft.Consumer>
            {(draft) =>
              (["local", "disk"] as const).map((choice) => (
                <button
                  type="button"
                  className="me-3 underline"
                  key={choice}
                  disabled={
                    workingSnapshot.editingBlocked ||
                    draft ||
                    localVisualDraftRef.current ||
                    sourceRecovery.blocked
                  }
                  onClick={async () => {
                    const current = persistence.getSnapshot();
                    const revision = workingSnapshot.conflict!.externalRevision;
                    if (
                      current.conflict?.externalRevision !== revision ||
                      current.editVersion !== workingSnapshot.editVersion ||
                      current.draftSource !== workingSnapshot.draftSource ||
                      current.editingBlocked ||
                      persistence.getPendingInput() ||
                      localVisualDraftRef.current
                    )
                      return;
                    if (
                      !(await (choice === "disk"
                        ? persistence.resolveWithDisk(revision)
                        : persistence.resolveWithLocal(revision)))
                    )
                      setSyncNotice({
                        label: gt`Review again`,
                        message: gt`The compared versions could not be applied. Check both files again.`,
                      });
                  }}
                >
                  {choice === "local"
                    ? gt`Save my draft over this version`
                    : gt`Use disk and keep my previous draft for this session`}
                </button>
              ))
            }
          </VisualDraft.Consumer>
        </details>
      ) : null}
      {persistence && workingSnapshot?.recoverySource != null && !workingSnapshot.conflict ? (
        <details className="max-h-48 overflow-auto p-2 text-sm">
          <summary>{gt`Review previous draft`}</summary>
          <pre className="whitespace-pre-wrap break-all">{workingSnapshot.recoverySource}</pre>
          <VisualDraft.Consumer>
            {(draft) => (
              <button
                type="button"
                className="underline"
                disabled={workingSnapshot.pending || draft}
                onClick={() => {
                  const now = persistence.getSnapshot();
                  if (
                    !now.pending &&
                    !now.conflict &&
                    !now.error &&
                    !now.editingBlocked &&
                    !localVisualDraftRef.current &&
                    now.editVersion === workingSnapshot.editVersion &&
                    now.recoverySource === workingSnapshot.recoverySource
                  )
                    persistence.restoreRecovery();
                }}
              >{gt`Restore previous draft`}</button>
            )}
          </VisualDraft.Consumer>
        </details>
      ) : null}
      {(showEditor || sourceRecovery.blocked) && sourceRecovery.recovery ? (
        <LatexVisualRecoveryBar
          key={sourceRecovery.recovery.identity}
          recovery={sourceRecovery.recovery}
          currentSource={props.contents}
          applicable={true}
          disabled={persistence === null}
          onApply={sourceRecovery.apply}
          onDiscard={sourceRecovery.discard}
        />
      ) : null}
      {sourceRecovery.storageFailed ? (
        <p role="status">
          <T>
            The local recovery copy could not be stored. Keep this document open until its workspace
            save succeeds.
          </T>
        </p>
      ) : null}
      <TemplateItem name="startBar" />
      <div
        className="scient-latex-content"
        ref={containerRef}
        data-latex-split={mode === "split" || undefined}
      >
        {showEditor ? (
          <div
            ref={primaryPaneRef}
            role="application"
            aria-label={gt`LaTeX source`}
            tabIndex={-1}
            className={cn("scient-latex-pane", mode === "split" ? "scient-latex-pane-sized" : null)}
            onPointerDownCapture={(event) => {
              // Read-only diffs have no input of their own. Keep unhandled typing
              // and paste in this pane instead of triggering type-to-focus chat.
              event.currentTarget.focus({ preventScroll: true });
              syncRequestRef.current += 1;
              containerRef.current?.dispatchEvent(
                new CustomEvent("scient-latex-source-interaction"),
              );
              sourceCitation.onPointerDown(event);
            }}
            onMouseDownCapture={sourceCitation.onMouseDown}
            onClickCapture={sourceCitation.onClick}
            onKeyDownCapture={(event) => {
              const shortcut = event.key.toLowerCase();
              const redoWithY =
                shortcut === "y" && event.ctrlKey && !event.metaKey && !event.shiftKey;
              if (
                sharedSource?.ownsHistory &&
                persistence &&
                !event.nativeEvent.isComposing &&
                !event.defaultPrevented &&
                !event.altKey &&
                (event.ctrlKey || event.metaKey) &&
                (shortcut === "z" || redoWithY) &&
                (document.activeElement === event.currentTarget ||
                  document.activeElement?.tagName === "DIFFS-CONTAINER") &&
                event.currentTarget.contains(document.activeElement)
              ) {
                // While PM owns this session, never let an empty branch or a
                // refused inverse fall through to Pierre's retained history.
                event.preventDefault();
                event.stopPropagation();
                const status = persistence.getSnapshot();
                const binding = sourceBinding.current;
                if (
                  !sourceRecovery.blocked &&
                  !localVisualDraftRef.current &&
                  !persistence.getPendingInput() &&
                  !status.editingBlocked &&
                  // A failing save holds nothing back: the writer's own edits still undo.
                  binding &&
                  binding.documentId === persistence.documentId &&
                  binding.editVersion === status.editVersion &&
                  binding.snapshot.source === status.draftSource &&
                  sharedSource.replay(event.shiftKey || redoWithY)
                ) {
                  event.currentTarget.focus({ preventScroll: true });
                  setSyncNotice(null);
                } else {
                  setSyncNotice({
                    label: gt`History unavailable`,
                    message: gt`No matching edit can be replayed in this document version. Check for pending changes or a linked file.`,
                  });
                }
                return;
              }
              syncRequestRef.current += 1;
              containerRef.current?.dispatchEvent(
                new CustomEvent("scient-latex-source-interaction"),
              );
            }}
            onDoubleClickCapture={(event) => {
              if (mode !== "split") return;
              const position = sourcePositionFromPointerEvent(event);
              if (!position) return;
              if (splitPreview === "pdf") handleForwardSync(position);
              else if (!linkedSourceReveal)
                navigateVisual(
                  props.relativePath,
                  persistence?.getSnapshot().draftSource ?? props.contents,
                  position.line,
                );
            }}
          >
            {linkedSourcePane ? (
              <LatexVisualSourcePane
                nativeHistoryGeneration={nativeHistoryGeneration}
                onSessionEdit={historyState?.shared ? sharedSource?.accepted : undefined}
                citationOpener={citationOpener}
                threadRef={props.threadRef}
                onCite={props.onCite}
                key={linkedSourceReveal?.path ?? props.relativePath}
                environmentId={props.environmentId}
                cwd={props.cwd}
                composerDraftTarget={props.composerDraftTarget}
                resolvedTheme={props.resolvedTheme}
                wordWrap={props.wordWrap}
                reveal={
                  linkedSourceReveal ?? {
                    path: props.relativePath,
                    requestId: props.revealRequestId,
                    ...(revealLine === null ? {} : { line: revealLine }),
                  }
                }
                onNavigateVisual={
                  mode === "split" && splitPreview === "visual"
                    ? (source, line) =>
                        navigateVisual(linkedSourceReveal?.path ?? props.relativePath, source, line)
                    : undefined
                }
              />
            ) : persistence === null || sourceRecovery.blocked ? (
              <LatexReadOnlyHalf
                threadRef={props.threadRef}
                onCite={props.onCite}
                cwd={props.cwd}
                relativePath={props.relativePath}
                contents={props.contents}
                resolvedTheme={props.resolvedTheme}
                wordWrap={props.wordWrap}
                onPostRender={props.onPostRender}
              />
            ) : (
              <MarkdownSourceSurface
                threadRef={props.threadRef}
                onCite={props.onCite}
                citationReveal={props.citationReveal}
                citationRootRelativePath={resolvedRootRelativePath ?? undefined}
                persistence={persistence}
                nativeHistoryGeneration={nativeHistoryGeneration}
                onSessionEdit={historyState?.shared ? sharedSource?.accepted : undefined}
                environmentId={props.environmentId}
                cwd={props.cwd}
                relativePath={props.relativePath}
                composerDraftTarget={props.composerDraftTarget}
                resolvedTheme={props.resolvedTheme}
                wordWrap={props.wordWrap}
                revealRequestId={props.revealRequestId}
                onPostRender={props.onPostRender}
              />
            )}
          </div>
        ) : null}

        {showRightPane || visualOpened ? (
          <div
            style={showRightPane ? undefined : { display: "none" }}
            className={cn(
              "scient-latex-viewer-shell",
              mode !== "split" && "scient-latex-viewer-shell-solo",
            )}
          >
            {showEditor ? (
              <ResizeSeparator
                className="absolute inset-y-0 -start-1"
                tabIndex={0}
                aria-label={gt`Resize LaTeX preview`}
                aria-valuemin={Math.round(MIN_LATEX_SPLIT_FRACTION * 100)}
                aria-valuemax={Math.round((1 - MIN_LATEX_SPLIT_FRACTION) * 100)}
                aria-valuenow={Math.round(splitFraction * 100)}
                {...separatorHandlers}
              />
            ) : null}
            {showVisual || visualOpened ? (
              <div style={{ display: showVisual ? "contents" : "none" }}>
                <VisualBarContent value={readerBarHost(visualSlot, true)}>
                  <ReaderBarHostContext value={visualHost}>
                    <Suspense fallback={<LatexDocumentPreparation />}>
                      <LatexResultFileDigests
                        value={
                          resultFileDigests?.scope === resultFileScope
                            ? resultFileDigests.digests
                            : null
                        }
                      >
                        {InkSurface && inkEnabled && !inkProject ? (
                          showVisual && (
                            <InkSurface
                              key={documentId ?? visualDraftKey}
                              snapshot={editorSourceSnapshot}
                              disabled={
                                !inkRootReady ||
                                props.truncated ||
                                persistence === null ||
                                renaming ||
                                sourceRecovery.blocked ||
                                sourceNeedsAttention
                              }
                              submit={handleInkEdit}
                              fallback={switchToStandardVisual}
                            />
                          )
                        ) : (
                          <LatexProjectVisualEditor
                            renderLinkedReader={
                              InkSurface && inkProject
                                ? (snapshot, count) =>
                                    showVisual && (
                                      <InkSurface
                                        snapshot={snapshot}
                                        linkedFiles={count}
                                        fallback={switchToStandardVisual}
                                      />
                                    )
                                : undefined
                            }
                            stableOpening
                            onOpenResult={openingKey === null ? undefined : reportVisualOpen}
                            sourceNavigation={showVisual ? visualNavigation : null}
                            citationSource={citationSource}
                            onCite={props.onCite}
                            onRevealSource={
                              mode === "split" && splitPreview === "visual"
                                ? revealVisualSource
                                : undefined
                            }
                            // The project's recovery copy is retired only when nothing is
                            // unsaved, so a failed or queued save of this file counts too.
                            selectedPending={sourcePending}
                            fileTruncated={props.truncated}
                            fileReadOnly={persistence === null}
                            onSaved={onVisualSaved}
                            onProjectStateChange={setVisualProjectState}
                            onOpenFileSource={openVisualFile}
                            rootRelativePath={openRootRelativePath}
                            rootResolutionMessage={
                              resolution.pending
                                ? gt`Finding the document…`
                                : (resolution.error ??
                                  gt`Choose the document to compile in the toolbar.`)
                            }
                            onRetryRootResolution={resolution.error ? resolution.retry : undefined}
                            rootResolutionPending={resolution.pending}
                            compiledBibliography={
                              build.snapshot?.rootRelativePath === resolvedRootRelativePath &&
                              build.snapshot.state === "succeeded" &&
                              !build.snapshot.pendingRerun
                                ? (build.snapshot.compiledBibliography ?? null)
                                : null
                            }
                            // The open document, not its path: an in-place rename keeps
                            // this editor, while its drafts move with `draftKey`.
                            key={documentId ?? visualDraftKey}
                            {...(documentId === null ? {} : { editorInstanceKey: documentId })}
                            source={workingSource}
                            sourceSnapshot={editorSourceSnapshot}
                            buildPageAnchors={pageAnchors}
                            onLocalDraftChange={reportLocalVisualDraft}
                            onProtectionChange={setVisualProtection}
                            draftKey={visualDraftKey}
                            fileRevision={workingSnapshot?.baselineRevision ?? props.revision}
                            environmentId={props.environmentId}
                            cwd={props.cwd}
                            relativePath={props.relativePath}
                            // Typing goes on through a conflict or a failed save:
                            // the session's notice asks, and the draft is kept.
                            disabled={
                              props.truncated ||
                              persistence === null ||
                              renaming ||
                              sourceRecovery.blocked
                            }
                            onEdit={handleVisualEdit}
                            flushReferenceEdits={persistence?.flushNow}
                            documentPersistence={visualPersistence}
                            onEditingChange={ignoreVisualEditing}
                            onOpenSource={openVisualSource}
                            onOpenRoot={openVisualRoot}
                            liveHistory={sourceSession?.registerHistory}
                            sourceSession={sourceSession}
                            registerFinishEditing={registerFinishVisualEditing}
                            registerSaveProject={registerSaveVisualProject}
                            registerBackgroundCommit={registerBackgroundVisualCommit}
                          />
                        )}
                      </LatexResultFileDigests>
                    </Suspense>
                  </ReaderBarHostContext>
                </VisualBarContent>
              </div>
            ) : null}
            {activePreview === "pdf" ? (
              <ReaderBarHostContext value={readerBarHost(readerSlot)}>
                <LatexViewerPane
                  descriptor={descriptor}
                  readerScope={
                    typeof props.composerDraftTarget === "string"
                      ? props.composerDraftTarget
                      : props.composerDraftTarget.threadId
                  }
                  readerKey={readerKey}
                  citeThread={
                    typeof props.composerDraftTarget === "string"
                      ? undefined
                      : props.composerDraftTarget
                  }
                  viewer={status.viewer}
                  toolchainMissing={status.toolchainMissing}
                  failureLine={status.firstDiagnosticLine ?? build.snapshot?.failureSummary ?? null}
                  {...(syncNavigation === undefined ? {} : { syncNavigation })}
                />
              </ReaderBarHostContext>
            ) : null}
          </div>
        ) : null}
      </div>
      {wordExportOpen && target !== null ? (
        <WordFileExportDialog
          environmentId={props.environmentId}
          cwd={props.cwd}
          relativePath={props.relativePath}
          rootRelativePath={target.relativePath}
          // Export reads the file on disk: flush first, and refuse while a
          // conflict or a failed save keeps the draft ahead of it.
          savedRevision={async () => {
            const prepared = await prepareDocument();
            return prepared?.isCurrent()
              ? (prepared.revisions.get(props.relativePath) ?? null)
              : null;
          }}
          onClose={() => setWordExportOpen(false)}
        />
      ) : null}
      {referenceCheckOpen ? (
        <ReferenceCheckDialog
          environmentId={props.environmentId}
          root={props.cwd}
          initialTarget={{ kind: "file", path: target?.relativePath ?? props.relativePath }}
          onOpenFile={(path, line) => {
            setReferenceCheckOpen(false);
            props.onOpenFileSource(path, line);
          }}
          onClose={() => setReferenceCheckOpen(false)}
        />
      ) : null}
    </div>
  );
}
