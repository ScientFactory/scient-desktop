import { useStableCallback } from "~/hooks/useStableCallback";
import { use, useLayoutEffect } from "react";
import type { EditorSelection } from "@pierre/diffs/edit";
import { revealFileEditorSelection, type SourceSelectionReveal } from "./fileEditorSourceReveal";
import {
  SourceCitationActions,
  type SourceCaretQuote,
} from "~/scient/fileSurfaces/SourceCitationActions";
// SCIENT-FORK:START
import {
  FILE_ACTIVE_RANGE_ATTRIBUTE,
  StaticTextFileSurface,
  type FilePostRender,
} from "~/scient/fileSurfaces/StaticTextFileSurface";
import { RetainedSourceUndoContext } from "~/scient/fileSurfaces/retainedSourceUndo";
import {
  retryScientViewerAsset,
  scientViewerRevisionSuffix,
  useScientViewerRefreshKey,
  scientViewerResource,
} from "~/scient/fileSurfaces/scientWorkspaceViewerRefresh";
import {
  ScientMathSourceToolbar,
  applyShownSource,
  focusFileEditorFromPanel,
  focusSourceCaret,
  minimalSourceEdit,
  moveEditorToSource,
  prepareWithoutUndo,
  scientEditorGutterUtility,
  useScientFileLineRange,
  scientFileEditorUnsafeCss,
  useScientFileEditorBindings,
} from "~/scient/fileSurfaces/scientFileEditorBindings";
import {
  applyScientFileRename,
  ScientDocumentSessionAdmissionFailure,
  scientDocumentSessionFile,
} from "~/scient/fileSurfaces/scientDocumentSession";
import {
  isScientNotebookFile,
  isScientWordFile,
  ScientComputeFileSurface,
  ScientDataFileTable,
  EditSheetButton,
  ScientLatexSurface,
  ScientNotebookSurface,
  ScientPdfReader,
  ScientSheetSurface,
  ScientSurfaceSuspense,
  ScientWordSurface,
} from "~/scient/fileSurfaces/scientLazyFileSurfaces";
import { useScientFileReadRecovery } from "~/scient/fileSurfaces/scientFileReadRecovery";
import { isScientDataFile } from "~/scient/dataTable/dataFiles";
import { useSavedDataViewPreview } from "~/scient/dataTable/useSavedDataViewPreview";
// Scient's revision-checked saves replace T3's fileSaveSessions (docs/internals/scient-file-saving.md).
import { useFileSaveCoordinator } from "~/scient/files/useFileSaveCoordinator";
// SCIENT-FORK:END
// SCIENT-FORK:START — the server's editor flush names a file whose input method is composing.
import { editorCompositions } from "~/scient/editorFlush/editorComposition";
// SCIENT-FORK:END
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type FileTabMode, useRightPanelStore } from "~/rightPanelStore";
import {
  CopyIcon,
  CheckIcon,
  Code2Icon,
  EyeIcon,
  PodcastIcon,
  QuoteIcon,
  Table2Icon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { shortcutLabelForCommand } from "~/keybindings";
import { type MessageResolver } from "~/i18n/messages";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Spinner } from "~/components/ui/spinner";
import { preloadLatexVisual } from "~/scient/fileSurfaces/latexSurfaceImports";
import { intendsLatexVisual } from "~/scient/latex/latexPreviewMode";
import { LatexDocumentPreparation } from "~/scient/latex/latexOpeningPresentation";
import { Button } from "~/components/ui/button";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EditorId } from "@t3tools/contracts/editor";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectFilePublicationAttention } from "@t3tools/contracts/project";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { filePreviewDelimiter } from "@t3tools/shared/delimitedPreview";
import { readPodcastDocument } from "@t3tools/shared/podcastDocument";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import {
  normalizeLineBreaks,
  VirtualizedFile,
  type FileContents,
  type GetHoveredLineResult,
  type SelectedLineRange,
} from "@pierre/diffs";
import {
  isWorkspaceAudioPreviewPath,
  isWorkspaceImagePreviewPath,
  isWorkspaceFontPreviewPath,
  isWorkspaceVideoPreviewPath,
  officePreviewKind,
  binaryPreviewKind,
} from "@t3tools/shared/filePreview";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import {
  Editor,
  type EditorChangeEvent,
  type EditorFactory,
  type EditorOptions,
} from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { useEditableAfterHighlight } from "./useEditableAfterHighlight";
import { useFilesystemReadAccess } from "~/state/filesystem";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { mediaFileReference } from "@t3tools/client-runtime/media-reference";
// SCIENT-FORK:START — FolderTree moved to the tab strip's Files button
import { Download, Globe, WrapTextIcon } from "lucide-react";
// SCIENT-FORK:END
import { MarkdownDownloadMenu } from "~/scient/documentExport/MarkdownDownloadMenu";
import {
  DocumentDownloadMenu,
  type DocumentDownloadActions,
} from "~/scient/documentExport/DocumentDownloadMenu";
import * as Schema from "effect/Schema";
import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";

import { isBrowserPreviewFile, openFileInPreview } from "~/browser/openFileInPreview";
import type { FileCitation } from "@t3tools/contracts/fileCitations";
import type { MarkdownCiteHandler } from "~/scient/markdownEditor/markdownCitation";
import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useOpenAssetUrlState } from "~/assets/openAssetUrl";
import { clientHostEnvironmentAtom } from "~/state/clientHostEnvironment";
import { dismissChatOverlaysIn } from "~/components/chat/dismissChatOverlaysIn";
import { OpenInPicker } from "~/components/chat/OpenInPicker";
import { fileManagerActionForPath } from "~/components/chat/OpenInPicker.logic";
import { MediaVideoPlayer } from "~/components/media/MediaVideoPlayer";
import {
  assetUrlFailureReason,
  useMediaUnavailableReasonText,
} from "~/scient/media/mediaUnavailableReason"; // SCIENT-FORK
import { MediaActions, type MediaActionSource } from "~/components/media/MediaActions";
import { useRemoteOpenState } from "~/remoteOpen";
import { useClientSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
// SCIENT-FORK:START — the file list's state moved to usePanelFilesOpen
import { useWindowPreference } from "~/scient/multiWindow/windowPreferences";
// SCIENT-FORK:END
import { useDiffThemeName } from "~/lib/diffRendering";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { FILE_PREVIEW_DIALOG_ID } from "~/lib/previewFocus";
import { useFileDownload } from "./useFileDownload";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { cn } from "~/lib/utils";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import type {
  HtmlFilePresentationRequest,
  LatexFilePresentationRequest,
  OpenFileOptions,
} from "~/rightPanelStore";
import {
  breadcrumbPathOf,
  retainedBreadcrumbTrail,
  trailChildOf,
  workspaceFileHostPath,
} from "./filePath";
import type { ChatFileAttachment } from "~/types";
import { isHostPath } from "@t3tools/shared/path";
import { ScrollArea } from "~/components/ui/scroll-area";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  buildFileReviewComment,
  fileLineRange,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import { assetEnvironment } from "~/state/assets";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { useServerConfigs } from "~/state/entities"; // SCIENT-FORK
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { hostEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { previewEnvironment } from "~/state/preview";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import {
  SCIENT_DEFAULT_RENDER_MARKDOWN,
  resolveHtmlRenderedState,
  resolveMarkdownRenderedState,
  markdownViewTransition,
  // SCIENT-FORK:START — usePanelFilesOpen resolves the file list's default
  // SCIENT-FORK:END
} from "~/scient/fileOpening/fileOpeningPolicy";
// SCIENT-FORK:START
import { usePanelFilesOpen } from "~/scient/rightPanel/PanelFilesColumn";
import { OfficeFileContext } from "~/scient/office/officeQuote"; // SCIENT-FORK
import { OfficeModeButton } from "~/scient/office/OfficeModeButton"; // SCIENT-FORK
import { officeLeftFor } from "~/scient/office/officeAnalytics"; // SCIENT-FORK
import { TabHistoryButtons } from "~/scient/rightPanel/tabHistory";
// SCIENT-FORK:END
import { scientificSourceLanguageOverride } from "~/scient/presentation/sourceLanguage";
import { computeSourceLanguageForPath } from "~/scient/compute/computeSourceLanguage";
import { computeFileContextId } from "~/scient/compute/computeContextStore";
import { useComputeFilePresentationStore } from "~/scient/compute/computeFilePresentationStore";
import { FileRenameButton } from "./FileRenameButton";
import { useNewDocument } from "~/scient/documents/useNewDocument";
import { normalizeMarkdownCreatePath } from "~/scient/markdownEditor/ui/ScientMarkdownCreateButton";
import type {
  LatexFileProtection,
  LatexRenameContext,
} from "~/scient/latex/source/ScientLatexSurface";
import { isScientMarkdownDocumentPath } from "~/scient/markdownEditor/markdownDocumentPaths";
import { ScientMarkdownPersistenceNotice } from "~/scient/markdownEditor/ui/ScientMarkdownPersistenceNotice";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  markdownViewGroup,
  useMarkdownPersistenceLease,
} from "~/scient/markdownEditor/persistence/useMarkdownPersistenceLease";
import { useMarkdownPersistenceGuards } from "~/scient/markdownEditor/persistence/useMarkdownPersistenceGuards";
import { useMarkdownSourcePersistence } from "~/scient/markdownEditor/persistence/useMarkdownSourcePersistence";
import {
  MarkdownPairedViews,
  useMarkdownViewActive,
  type MarkdownViewBinding,
} from "~/scient/markdownEditor/host/MarkdownPairedViews";
import type {
  MarkdownViewKind,
  MarkdownViewSwitch,
} from "~/scient/markdownEditor/host/markdownViewSwitch";
import {
  useMarkdownSourceView,
  useShownSourceText,
} from "~/scient/markdownEditor/host/sourceViewParticipant";
import {
  pierreForm,
  pierreLineEnding,
  pierreText,
  sourcePatchesForPierreChanges,
} from "~/scient/markdownEditor/host/sourceLineEndings";
import {
  rememberSourceView,
  rememberedSourceView,
} from "~/scient/markdownEditor/host/sourceViewMemory";
import {
  applyDocumentSourcePatches,
  normalizeSourceLineBreaks,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";
import type { MarkdownPersistenceLease } from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import {
  documentIdentity,
  documentSessionIsCurrent,
} from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { workspacePdfSourceForPreview } from "~/scient/pdf/pdfSource";
import { MissingFileNotice } from "~/scient/fileSurfaces/FileNotice";
import {
  ScientFileFreshnessNotices,
  ScientFileFreshnessStatus,
  ScientFileReloadButton,
} from "~/scient/fileSurfaces/ScientFileFreshnessControls";
import { ScientFileRevisionBoundary } from "~/scient/fileSurfaces/ScientFileRevisionBoundary"; // SCIENT-FORK
import {
  ScientDocumentShelf,
  ShelfHeaderContext,
  ShelfItem,
  useShelfParked,
  useChangesWhileShown,
} from "~/scient/documentShelf/ScientDocumentShelf"; // SCIENT-FORK
import { ScientFileVersionHistory } from "~/scient/fileSurfaces/ScientFileVersionHistory";
// SCIENT-FORK:START — Overleaf sync state beside "Saved"
import { OverleafFileChip } from "~/scient/overleaf/OverleafFileChip";
import { OverleafConflictActions } from "~/scient/overleaf/OverleafConflictActions";
// SCIENT-FORK:END
// SCIENT-FORK:START — an audio or video file's Transcribe, or its transcript
import { TranscribeFileAction } from "~/scient/recordings/useTranscribeFile";
// SCIENT-FORK:END
import {
  type FileSaveResolution,
  useSessionFileWatch,
  useWorkspaceFileRefresh,
} from "~/scient/fileSurfaces/useWorkspaceFileRefresh";
import { usePendingSurfaceDeparture } from "~/scient/fileSurfaces/usePendingSurfaceDeparture";
import { mediaFailureCopy, readOnlyNotice } from "~/scient/fileSurfaces/fileFailureCopy";

import type { AttachPreviewFile } from "../media/mediaContent";
import { AttachmentFilePreview } from "./AttachmentFilePreview";
import { AudioPreview, browserCanPlayAudio } from "./AudioPreview";
import { BrowserDocumentFrame, isPdfPreviewFile } from "./BrowserDocumentFrame";
import { LargeTextPreview } from "./LargeTextPreview";
import { PreviewImage } from "./PreviewImage";
import FileBrowserPanel from "./FileBrowserPanel";
import { FileExplorerPane } from "./FileExplorerPane";
import { FileBreadcrumbs } from "./FileBreadcrumbs";
import { ChunkedMarkdown } from "./ChunkedMarkdown";
import { markdownPieces } from "./markdownPieces";
import { createPositionMemory, PreviewPositionKey, previewPositionKey } from "./previewPosition";
import {
  type FileCommentAnnotationEntry,
  type FileCommentAnnotationGroup,
  type FileCommentLineAnnotation,
  formatFileCommentRange,
  nextFileCommentId,
  normalizeFileCommentRange,
  remapFileCommentAnnotations,
  promptFileCommentEntries,
} from "./fileCommentAnnotations";
import { clearFileEditorNativeSelection, installFileEditorDismissal } from "./fileEditorDismissal";
import {
  FILE_LINK_REVEAL_ATTRIBUTE,
  FILE_SURFACE_SUBHEADER_CLASS,
  FileSurfaceAction,
  FileSurfaceFailure,
  FileSurfaceLoading,
} from "./fileSurfaceChrome";
import { type ReadOnlySourceQuoteSelection } from "./ReadOnlySourcePreview";
import {
  type FileLineSelectionRange,
  FileSelectionToolbar,
  hasNonCollapsedEditorSelection,
  type ResolvedFileSelection,
  resolveEditorSelectedLineRange,
  resolveMountedLineSelectionPlacement,
  resolveVisibleSelectionPlacement,
} from "./FileSelectionToolbar";
import LargeFilePreview from "./LargeFilePreview";
import { countLineBreaks } from "./fullFileText";
import { FULL_TEXT_MAX_BYTES } from "./largeTextProtocol";
import { resolveCenteredFileLineScrollTop, resolveFileRevealLine } from "./fileLineReveal";
import { DiffCommentAnnotation } from "../diffs/DiffCommentAnnotation";
import { useLongLineNotes } from "../diffs/StyledDiffCodeView";
import { projectFileCacheKey } from "./fileContentRevision";
import { FileBreadcrumbNavigator } from "./FileBreadcrumbNavigator";
import {
  isLatexPreviewFile,
  keepsBoundedSourceView,
  isMarkdownPreviewFile,
  resolveMarkdownTaskPreviewUpdate,
  RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY,
  RENDER_MARKDOWN_STORAGE_KEY,
  resolveFilePreviewPath,
  shouldShowFileExplorer,
  workspaceAssetResource,
} from "./filePreviewMode";
import { useInPlaceRename } from "~/scient/fileSurfaces/useInPlaceRename";
import {
  newDocuments,
  pathHasLeftoverDrafts,
  templateEdits,
} from "~/scient/documents/newDocuments";
import { getProjectFileQueryAtom, setProjectFileQueryData } from "./projectFilesQueryState";
import { restoreFileCommentAnnotations } from "./fileCommentAnnotations";
import {
  noteChangedFileComments,
  noteOpenedFileComments,
  withoutDroppedFileComments,
} from "../../scient/fileSurfaces/dropChangedFileComments";

const NO_FILE_REVISION_ATOM = Atom.make(null);

interface FilePreviewPanelProps {
  // SCIENT-FORK:START — the tab this view fills, for its Back and Forward history
  scientSurfaceId?: string | undefined;
  // SCIENT-FORK:END
  onCiteFile?: MarkdownCiteHandler;
  fileCitation?: FileCitation | undefined;
  environmentId: EnvironmentId;
  cwd: string;
  projectName: string;
  projectId?: ProjectId | undefined;
  relativePath: string | null;
  attachment?: ChatFileAttachment;
  /**
   * Workspace documents whose previews stay mounted while the panel shows another file, in a
   * stable order. The right panel keeps the Office documents of its recent tabs this way.
   */
  // SCIENT-FORK:START — unread: ScientDocumentShelf keeps recent documents.
  keptDocumentPaths?: ReadonlyArray<string> | undefined;
  // SCIENT-FORK:END
  onAttachFile?: AttachPreviewFile | undefined;
  threadRef: ScopedThreadRef;
  /** Shown over the chat to read one file: Markdown opens rendered and the explorer closed. */
  dialog?: boolean;
  savePosition?: RefObject<(() => void) | null>;
  composerDraftTarget: ScopedThreadRef | DraftId;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  openInShortcutEnabled: boolean;
  revealLine: number | null;
  revealRequestId: number;
  htmlPresentationRequest: HtmlFilePresentationRequest | null;
  latexPresentationRequest: LatexFilePresentationRequest | null;
  latexRootRelativePath: string | null;
  latexSourceReveal?: { readonly id: number; readonly revision: string } | undefined;
  onSettleReveal?: ((relativePath: string, revealRequestId: number) => void) | undefined;
  onOpenFile: (relativePath: string, tabMode?: FileTabMode) => void;
  /** The open file was renamed: its tab follows it to the new path, keeping its state. */
  onFileMoved: (fromPath: string, toPath: string) => void;
  /** Ordinary renames reopen the file at its new path. */
  onFileRenamed: (fromPath: string, toPath: string) => void;
  onOpenFileSource: (relativePath: string, line?: number, options?: OpenFileOptions) => void;
  onHtmlPresentationRequestHandled: (
    relativePath: string,
    request: HtmlFilePresentationRequest,
  ) => void;
  onLatexPresentationRequestHandled: (
    relativePath: string,
    request: LatexFilePresentationRequest,
  ) => void;

  onNavigateFolder: (relativePath: string, folderTrail: string, keepSource: boolean) => void;
  /** Retained descendant breadcrumb path after navigating up; see navigateFolder. */
  folderTrail: string | undefined;
  onPendingChange: (relativePath: string, pending: boolean) => void;
  selectedFilePending: boolean;
  workspaceMutationId: string | null;
}

const MermaidFilePreview = lazy(() =>
  import("./MermaidFilePreview").then((module) => ({ default: module.MermaidFilePreview })),
);
const PodcastFileView = lazy(() =>
  import("~/scient/podcast/PodcastFileView").then((module) => ({
    default: module.PodcastFileView,
  })),
);

// SCIENT-FORK:START — the file list's storage key lives with usePanelFilesOpen
// SCIENT-FORK:END
const RENDER_BROWSER_FILE_STORAGE_KEY = "t3code.renderBrowserFile";
const RENDER_TABLE_STORAGE_KEY = "t3code.renderTable";

function workspaceViewerAssetResource(
  input: {
    readonly threadRef: ScopedThreadRef;
    readonly draft: boolean;
    readonly absolutePath: string;
    readonly workspaceRoot: string;
    readonly relativePath: string;
  },
  kind: "workspace-file" | "media-file",
  htmlDocument?: boolean,
) {
  const threadResource = scientViewerResource(input, htmlDocument);
  return input.draft
    ? workspaceAssetResource({
        kind,
        threadRef: input.threadRef,
        draft: true,
        workspaceRoot: input.workspaceRoot,
        absolutePath: input.absolutePath,
      })
    : threadResource;
}
// SCIENT-FORK:START — the Markdown surface loads on first use
// SCIENT-FORK: no view switch yet (another file type, or the Markdown views still mounting).
const noMarkdownViewSubscription = () => () => undefined;

const ScientMarkdownFileSurface = lazy(() =>
  import("~/scient/markdownEditor/ScientMarkdownFileSurface").then((module) => ({
    default: module.ScientMarkdownFileSurface,
  })),
);
// SCIENT-FORK:END

function WorkspaceImagePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly alt: string;
  readonly refreshKey: number;
}) {
  const isLocalFile = useAtomValue(clientHostEnvironmentAtom(props.environmentId));
  // SCIENT-FORK:START — persisted threads use the rooted tab-path locator; drafts use the upstream draft resource.
  const resource = workspaceViewerAssetResource(props, "workspace-file");
  const messages = useMessages();
  // SCIENT-FORK:END
  const { assetUrl } = useOpenAssetUrlState(props.environmentId, resource);
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  // SCIENT-FORK:START — reload when the file's watcher reports a change
  useScientViewerRefreshKey(props.refreshKey, assetUrl.refresh, setFailedUrl);
  const revisionSuffix = scientViewerRevisionSuffix(assetUrl, props.refreshKey);
  // SCIENT-FORK:END
  const imageUrl = assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;
  const actionsSource: MediaActionSource = {
    kind: "image",
    name: props.alt,
    src: imageUrl,
    reference: mediaFileReference(props.absolutePath, props.workspaceRoot),
    asset: { environmentId: props.environmentId, resource },
  };

  if (assetUrl._tag === "Failure" || (imageUrl !== null && failedUrl === imageUrl)) {
    return (
      <MediaActions source={actionsSource}>
        {/* A plain element receives the menu trigger's handlers and ref. */}
        <div className="flex min-h-0 flex-1 flex-col">
          <FileSurfaceFailure
            // SCIENT-FORK: failure copy in the active language.
            {...mediaFailureCopy("image", messages)}
            retrying={retrying || (assetUrl._tag === "Failure" && assetUrl.waiting === true)}
            onRetry={() =>
              // Keep the failure (busy) until renewed authorization arrives, so
              // the old URL is not shown, and cannot fail, in the meantime.
              retryScientViewerAsset(refreshAssetUrl, setRetrying, () => setFailedUrl(null))
            }
          />
        </div>
      </MediaActions>
    );
  }

  return assetUrl._tag === "Success" && imageUrl !== null ? (
    <MediaActions source={actionsSource}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <PreviewImage
          key={imageUrl}
          src={imageUrl}
          name={props.alt}
          isLocalFile={isLocalFile}
          onError={() => setFailedUrl(imageUrl)}
        />
      </div>
    </MediaActions>
  ) : (
    <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
      <Spinner size="lg" />
    </div>
  );
}

interface HtmlPreviewFrame {
  readonly revision: string | null;
  readonly url: string;
  /** The reconnect it was loaded after: a frame does not tell a cut or failed page from a whole one. */
  readonly reconnects: number;
  /** When the loaded page's grant is about to expire and a fresh URL has to replace it. */
  readonly renewAt: number;
}

const HTML_PREVIEW_RENEW_BEFORE_EXPIRY_MS = 2 * 60_000;
// Grants last an hour. A client clock far from the server's would otherwise renew at once, forever.
const HTML_PREVIEW_MIN_GRANT_HOLD_MS = 3 * 60_000;
const HTML_PREVIEW_MAX_GRANT_HOLD_MS = 60 * 60_000;

const htmlPreviewFrame = (
  minted: {
    readonly revision: string | null;
    readonly url: string;
    readonly reconnects: number;
    readonly expiresAt: number;
  },
  now: number,
): HtmlPreviewFrame => ({
  revision: minted.revision,
  url: minted.url,
  reconnects: minted.reconnects,
  renewAt: Math.min(
    Math.max(
      minted.expiresAt - HTML_PREVIEW_RENEW_BEFORE_EXPIRY_MS,
      now + HTML_PREVIEW_MIN_GRANT_HOLD_MS,
    ),
    now + HTML_PREVIEW_MAX_GRANT_HOLD_MS,
  ),
});

function withRefreshRevision(
  workspaceMutationId: string | null,
  refreshRevision: number,
): string | null {
  if (refreshRevision === 0) return workspaceMutationId;
  return workspaceMutationId === null
    ? `refresh:${refreshRevision}`
    : `${workspaceMutationId}:refresh:${refreshRevision}`;
}

/** Opaque-origin HTML cannot reach app storage; adjacent assets may be outside the workspace. */
export function WorkspaceBrowserPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly title: string;
  readonly workspaceMutationId: string | null;
  readonly refreshKey: number;
  // SCIENT-FORK: Reload file always reloads the page.
  readonly manualReloadKey: number;
  readonly refreshRevision?: number;
}) {
  // SCIENT-FORK:START — preserve rooted file and HTML document semantics for persisted threads.
  const resource = workspaceViewerAssetResource(props, "workspace-file", true);
  const messages = useMessages();
  // SCIENT-FORK:END
  const refreshRevision = props.refreshRevision ?? 0;
  // Each workspace mutation or manual refresh re-mints the URL: a file outside the workspace is
  // signed by its inode, which an atomic replace changes.
  // SCIENT-FORK:START — so does each change the file's watcher reports, and Reload file.
  const refreshSuffix = refreshRevision > 0 ? `:refresh:${refreshRevision}` : "";
  const mintRevision = `${props.workspaceMutationId ?? ""}:${props.refreshKey}:${props.manualReloadKey}${refreshSuffix}`;
  const { assetUrl, reconnects } = useOpenAssetUrlState(
    props.environmentId,
    resource,
    mintRevision,
  );
  // SCIENT-FORK:END
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  // Servers that report the file's revision let an unchanged page stay loaded.
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  // SCIENT-FORK:START — watcher changes stand in for missing file revisions. Reload is unconditional.
  const latestRevision = withRefreshRevision(
    `${fileRevision ?? props.refreshKey}:${props.manualReloadKey}`,
    refreshRevision,
  );
  // SCIENT-FORK:END
  // The HTML frame keeps the URL it loaded, so it moves only once a re-minted URL has arrived.
  const [frame, setFrame] = useState<HtmlPreviewFrame | null>(null);
  const [endingGrant, setEndingGrant] = useState<string | null>(null);
  const grantEnding = frame !== null && endingGrant === frame.url;
  if (
    assetUrl._tag === "Success" &&
    (frame === null ||
      (!assetUrl.waiting &&
        (frame.revision !== latestRevision ||
          frame.reconnects !== reconnects ||
          (grantEnding && frame.url !== assetUrl.url))))
  ) {
    const { url, expiresAt } = assetUrl;
    setFrame(() =>
      htmlPreviewFrame({ revision: latestRevision, url, reconnects, expiresAt }, Date.now()),
    );
  }
  const renewGrant = useEffectEvent((url: string) => {
    setEndingGrant(url);
    // A command may have minted the next URL already; otherwise ask for it.
    if (assetUrl._tag === "Success" && assetUrl.url === url) {
      void refreshAssetUrl().catch(() => undefined);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mints a fresh URL shortly before the loaded page's grant expires
  useEffect(() => {
    if (frame === null) return;
    const timer = setTimeout(() => renewGrant(frame.url), frame.renewAt - Date.now());
    return () => clearTimeout(timer);
  }, [frame]);
  const revision = frame?.revision ?? latestRevision;
  const url = assetUrl._tag !== "Success" ? null : (frame?.url ?? assetUrl.url);
  const revisionSuffix =
    revision === null
      ? ""
      : `${url?.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;

  if (assetUrl._tag === "Failure") {
    return (
      <FileSurfaceFailure
        // SCIENT-FORK: failure copy in the active language.
        {...mediaFailureCopy("document", messages)}
        retrying={assetUrl.waiting === true}
        onRetry={assetUrl.refresh}
      />
    );
  }
  if (assetUrl._tag !== "Success") {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
        <Spinner size="lg" />
      </div>
    );
  }
  const documentId = `${props.environmentId}:${resource._tag}:${props.threadRef.threadId}:${props.absolutePath}`;
  return (
    <BrowserDocumentFrame
      src={`${url}${revisionSuffix}`}
      documentKey={`${documentId}:${revision}:${frame?.renewAt}:${frame?.reconnects}`}
      documentId={documentId}
      title={props.title}
    />
  );
}

function WorkspaceVideoPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly name: string;
  readonly workspaceMutationId: string | null;
  readonly refreshKey: number;
  readonly refreshRevision: number;
}) {
  const reference = mediaFileReference(props.absolutePath, props.workspaceRoot);
  const resource = workspaceAssetResource({
    kind: "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  // Each workspace mutation re-mints the URL, so an edited file loads its new bytes.
  const { assetUrl } = useOpenAssetUrlState(
    props.environmentId,
    resource,
    withRefreshRevision(props.workspaceMutationId, props.refreshRevision),
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  // SCIENT-FORK:START — native watcher changes refresh the media locator.
  useScientViewerRefreshKey(props.refreshKey, refreshAssetUrl);
  // SCIENT-FORK:END
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const revision = withRefreshRevision(
    fileRevision ??
      // SCIENT-FORK:START — older servers omit native file revisions.
      (props.workspaceMutationId === null && props.refreshKey === 0
        ? null
        : `${props.workspaceMutationId ?? ""}:${props.refreshKey}`),
    // SCIENT-FORK:END
    props.refreshRevision,
  );
  const revisionSuffix =
    revision === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;
  const latestUrl = assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;
  // SCIENT-FORK:START — say why the server could not sign the file.
  const reasonText = useMediaUnavailableReasonText();
  // SCIENT-FORK:END

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
      <MediaVideoPlayer
        src={latestUrl}
        sourceFailed={assetUrl._tag === "Failure"}
        // SCIENT-FORK: the reason the file could not be opened.
        unavailableDetail={
          assetUrl._tag === "Failure" ? reasonText(assetUrlFailureReason(assetUrl)) : undefined
        }
        label={props.name}
        revision={revision}
        preload="metadata"
        className="flex h-full min-h-0 w-full max-w-5xl items-center justify-center"
        videoClassName="aspect-auto max-h-full w-auto max-w-full"
        onRetry={refreshAssetUrl}
        actionsSource={{
          kind: "video",
          name: props.name,
          src: latestUrl,
          reference,
          asset: { environmentId: props.environmentId, resource },
        }}
      />
    </div>
  );
}

export function WorkspaceAudioPreview(
  props: {
    readonly environmentId: EnvironmentId;
    readonly absolutePath: string;
    readonly workspaceRoot: string;
    readonly name: string;
    readonly workspaceMutationId: string | null;
    /** Advances when the file's native watcher reports a change. */
    readonly refreshKey: number;
    readonly refreshRevision?: number;
  } & (
    | { readonly threadRef: ScopedThreadRef; readonly draft: boolean }
    | { readonly threadRef?: undefined; readonly draft: true }
  ),
) {
  const messages = useMessages();
  const resource = props.threadRef
    ? workspaceAssetResource({
        kind: "media-file",
        threadRef: props.threadRef,
        draft: props.draft,
        workspaceRoot: props.workspaceRoot,
        absolutePath: props.absolutePath,
      })
    : { _tag: "draft-workspace-file" as const, cwd: props.workspaceRoot, path: props.absolutePath };
  const { assetUrl } = useOpenAssetUrlState(
    props.environmentId,
    resource,
    withRefreshRevision(props.workspaceMutationId, props.refreshRevision ?? 0),
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  // SCIENT-FORK:START — native watcher changes also clear a failed audio locator.
  useScientViewerRefreshKey(props.refreshKey, refreshAssetUrl, setFailedUrl);
  // SCIENT-FORK:END
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const revision = withRefreshRevision(
    fileRevision ??
      // SCIENT-FORK:START — older servers omit native file revisions.
      (props.workspaceMutationId === null && props.refreshKey === 0
        ? null
        : `${props.workspaceMutationId ?? ""}:${props.refreshKey}`),
    // SCIENT-FORK:END
    props.refreshRevision ?? 0,
  );
  const revisionSuffix =
    revision === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;
  const url = assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;
  // SCIENT-FORK:START — a refused file names its reason instead of the likely causes.
  const reasonText = useMediaUnavailableReasonText();
  const refusedReason = assetUrl._tag === "Failure" ? assetUrlFailureReason(assetUrl) : null;
  // SCIENT-FORK:END
  if (assetUrl._tag === "Failure" || (url !== null && failedUrl === url)) {
    return (
      <FileSurfaceFailure
        // SCIENT-FORK: failure copy in the active language.
        {...mediaFailureCopy("audio", messages)}
        // SCIENT-FORK:START
        {...(refusedReason !== null && refusedReason !== "unreadable"
          ? { description: reasonText(refusedReason) }
          : {})}
        // SCIENT-FORK:END
        retrying={retrying}
        onRetry={() => {
          setFailedUrl(null);
          retryScientViewerAsset(refreshAssetUrl, setRetrying);
        }}
      />
    );
  }
  if (url === null) return <FileSurfaceLoading />;
  return (
    <AudioPreview
      src={url}
      name={props.name}
      revision={revision}
      onError={() => setFailedUrl(url)}
    />
  );
}

function updateFileLinkReveal(fileContainer: HTMLElement, line: number | null): void {
  const root = fileContainer.shadowRoot ?? fileContainer;
  for (const element of root.querySelectorAll<HTMLElement>(`[${FILE_LINK_REVEAL_ATTRIBUTE}]`)) {
    element.removeAttribute(FILE_LINK_REVEAL_ATTRIBUTE);
  }
  if (line === null) return;

  root
    .querySelector<HTMLElement>(`[data-line="${line}"]`)
    ?.setAttribute(FILE_LINK_REVEAL_ATTRIBUTE, "");
  root
    .querySelector<HTMLElement>(`[data-column-number="${line}"]`)
    ?.setAttribute(FILE_LINK_REVEAL_ATTRIBUTE, "");
}

const REVEAL_MAX_ATTEMPTS = 30;
/** Hold the reveal target against late focus/restoration scroll resets. */
const REVEAL_GUARD_FRAMES = 20;
const REVEAL_GUARD_TOLERANCE_PX = 2;
/** A restore that takes longer than this finishes in view, so the file never stays blank. */
const RESTORE_MAX_HIDDEN_MS = 500;

interface ReadingPosition {
  /** The first line in view; null when its rows had not rendered yet. */
  readonly line: number | null;
  /** How far the view is scrolled past the top of that line, or of the file. */
  readonly offset: number;
}

function readingPosition(
  fileContainer: HTMLElement,
  scrollContainer: HTMLElement,
): ReadingPosition | null {
  if (scrollContainer.scrollTop === 0) return null;
  const viewportTop = scrollContainer.getBoundingClientRect().top;
  const root = fileContainer.shadowRoot ?? fileContainer;
  for (const row of root.querySelectorAll<HTMLElement>("[data-line]")) {
    const { top, bottom } = row.getBoundingClientRect();
    if (bottom > viewportTop) return { line: Number(row.dataset.line), offset: viewportTop - top };
  }
  return { line: null, offset: scrollContainer.scrollTop };
}

interface FileRevealState {
  frameId: number | null;
  cancelGuard: (() => void) | null;
  handledRequestId: number | null;
  latestRequestId: number | null;
  /** Where the path's code view was when it last unmounted, restored when it is shown again. */
  position: ReadingPosition | null;
  scrollContainer: HTMLElement | null;
  /** Set until the view shows `position` or the reader scrolls. */
  cancelRestore: (() => void) | null;
  /** Where the view settled on the revealed line, while it is still there. */
  revealedScrollTop: number | null;
  savedBeforeClose: boolean;
  /** The last resolved line, kept because every scroll that mounts rows asks for it again. */
  resolved: {
    readonly contents: string;
    readonly line: number | null;
    readonly citation: FileCitation | undefined;
    readonly complete: boolean | undefined;
    readonly target: number | null;
  } | null;
}

const codeScrollPositions = createPositionMemory<{
  position: ReadingPosition | null;
  handledRequestId: number | null;
}>();

// SCIENT-FORK:START — the same reveal follows a rename and is shared with the LaTeX source pane.
type LineReveal = (scroller: "virtualizer" | "codeView", complete?: boolean) => FilePostRender;

export function useFileLineReveal(
  relativePath: string | null,
  revealLine: number | null,
  revealRequestId: number,
  citation?: FileCitation,
  markLine = true,
  positionKeyFor?: (path: string) => string,
  savePosition?: FilePreviewPanelProps["savePosition"],
): {
  readonly onPostRender: LineReveal;
  readonly move: (from: string, to: string) => void;
} {
  // SCIENT-FORK:END
  const [revealStatesByPath] = useState(() => new Map<string, FileRevealState>());
  // SCIENT-FORK:START — an in-place rename carries a handled reveal along, never replays it
  const move = (from: string, to: string) => {
    const fromKey = positionKeyFor?.(from) ?? from;
    const toKey = positionKeyFor?.(to) ?? to;
    const state = revealStatesByPath.get(fromKey);
    if (state === undefined) return;
    revealStatesByPath.delete(fromKey);
    revealStatesByPath.set(toKey, state);
  };
  // SCIENT-FORK:END
  const onPostRender: LineReveal = (scroller, complete) => (fileContainer, instance, phase) => {
    if (relativePath === null) return;

    const positionKey = positionKeyFor?.(relativePath) ?? null;
    const stateKey = positionKey ?? relativePath;
    const existingState = revealStatesByPath.get(stateKey);
    const saved =
      existingState?.latestRequestId === revealRequestId
        ? undefined
        : codeScrollPositions.get(positionKey);
    const state: FileRevealState = existingState ?? {
      frameId: null,
      cancelGuard: null,
      handledRequestId: saved?.handledRequestId ?? null,
      latestRequestId: saved?.handledRequestId ?? null,
      position: saved?.position ?? null,
      scrollContainer: null,
      cancelRestore: null,
      revealedScrollTop: null,
      savedBeforeClose: false,
      resolved: null,
    };
    if (!existingState) revealStatesByPath.set(stateKey, state);

    const cancelPendingReveal = () => {
      if (state.frameId !== null) {
        cancelAnimationFrame(state.frameId);
        state.frameId = null;
      }
      state.cancelGuard?.();
      state.cancelRestore?.();
      state.cancelRestore = null;
    };

    const scrollContainer = fileContainer.closest<HTMLElement>(".file-preview-virtualizer");

    if (phase === "unmount") {
      state.resolved = null;
      if (savePosition) savePosition.current = null;
      // A view torn down before its restore finished never showed the saved position, so keep it.
      const restorePending = state.cancelRestore !== null;
      cancelPendingReveal();
      // A rebuilt view estimates its wrapped line heights again, so save the line, not the offset.
      if (scrollContainer && !restorePending) {
        state.position = readingPosition(fileContainer, scrollContainer);
      }
      // Starting the worker pool rebuilds the viewer right after its first render.
      if (
        state.revealedScrollTop !== null &&
        state.revealedScrollTop === scrollContainer?.scrollTop
      ) {
        state.handledRequestId = null;
      }
      // Closing the dialog can reset its scroll before this runs; keep what was saved on the way out.
      if (!state.savedBeforeClose) {
        codeScrollPositions.set(positionKey, {
          position: state.position,
          handledRequestId: state.handledRequestId,
        });
      }
      state.savedBeforeClose = false;
      state.revealedScrollTop = null;
      state.scrollContainer = null;
      return;
    }

    const contents = instance.file?.contents;
    if ((revealLine === null && !citation?.sourceSelection) || contents === undefined) {
      state.resolved = null;
    } else if (
      state.resolved?.line !== revealLine ||
      state.resolved.citation !== citation ||
      state.resolved.complete !== complete ||
      state.resolved.contents !== contents
    ) {
      state.resolved = {
        contents,
        line: revealLine,
        citation,
        complete,
        target: resolveFileRevealLine(contents, revealLine, citation, complete),
      };
    }
    const targetLine = state.resolved?.target ?? null;
    updateFileLinkReveal(fileContainer, markLine ? targetLine : null);

    if (!(instance instanceof VirtualizedFile)) return;

    if (savePosition && scrollContainer) {
      savePosition.current = () => {
        if (state.cancelRestore || state.revealedScrollTop === scrollContainer.scrollTop) return;
        if (revealLine !== null && state.handledRequestId !== revealRequestId) return;
        state.savedBeforeClose = true;
        codeScrollPositions.set(positionKey, {
          position: readingPosition(fileContainer, scrollContainer),
          handledRequestId: revealRequestId,
        });
      };
    }

    if (state.latestRequestId !== revealRequestId) {
      cancelPendingReveal();
      state.latestRequestId = revealRequestId;
      state.handledRequestId = null;
      // A panel already showing the file must also take the dialog's reading position.
      if (saved?.handledRequestId === revealRequestId && scrollContainer) {
        state.handledRequestId = revealRequestId;
        state.position = saved.position;
        state.revealedScrollTop = null;
        state.scrollContainer = null;
        scrollContainer.scrollTop = 0;
      }
    }

    if (scrollContainer && state.scrollContainer !== scrollContainer) {
      state.scrollContainer = scrollContainer;
      const { position } = state;
      // A pending line reveal owns the scroll position.
      if (
        position &&
        ((revealLine === null && !citation?.sourceSelection) ||
          state.handledRequestId === revealRequestId)
      ) {
        const { offset } = position;
        let { line } = position;
        let frameId = 0;
        let scrollsLeft = REVEAL_MAX_ATTEMPTS;
        const readerInput = new AbortController();
        // Measuring rows takes a few frames, which would show the file stepping down from its top.
        // Opacity, unlike visibility, lets the editor take focus meanwhile.
        const show = () => {
          scrollContainer.style.opacity = "";
        };
        scrollContainer.style.opacity = "0";
        const showTimer = setTimeout(show, RESTORE_MAX_HIDDEN_MS);
        const finishRestore = () => {
          // A late call must not show a view that a newer restore has hidden.
          if (readerInput.signal.aborted) return;
          readerInput.abort();
          clearTimeout(showTimer);
          show();
          if (state.cancelRestore === cancelRestore) state.cancelRestore = null;
        };
        const scrollToSavedLine = (savedLine: number) => {
          scrollsLeft -= 1;
          instance.scrollToLine(savedLine, "start", onScrolled);
        };
        const onScrolled = (result: "settled" | "cancelled") => {
          if (result === "cancelled") {
            // Teardown also cancels the scroll, right before the unmount phase reads `cancelRestore`.
            queueMicrotask(finishRestore);
            return;
          }
          // CodeView can still place rows it measured this frame, which would undo a scroll made now.
          frameId = requestAnimationFrame(() => {
            const row = (fileContainer.shadowRoot ?? fileContainer).querySelector(
              `[data-line="${line}"]`,
            );
            const rowRect = row?.getBoundingClientRect();
            const distance = rowRect
              ? rowRect.top - scrollContainer.getBoundingClientRect().top
              : Infinity;
            // Rows measured on arrival can make the file taller than the height that clamped the scroll.
            if (line !== null && distance > scrollContainer.clientHeight && scrollsLeft > 0) {
              // The file can have lost the saved line since.
              line =
                resolveFileRevealLine(instance.file?.contents ?? "", line, undefined, complete) ??
                line;
              scrollToSavedLine(line);
              return;
            }
            // A wider panel or wrapping turned off makes the row shorter than the saved offset.
            if (rowRect)
              scrollContainer.scrollTop += distance + Math.min(offset, rowRect.height - 1);
            finishRestore();
          });
        };
        const cancelRestore = () => {
          cancelAnimationFrame(frameId);
          instance.cancelScroll(onScrolled);
          finishRestore();
        };
        const restoreScroll = (attempt: number) => {
          frameId = requestAnimationFrame(() => {
            if (!scrollContainer.isConnected || scrollContainer.scrollTop !== 0) {
              finishRestore();
              return;
            }
            // Wait for the virtualizer to size the file so the scroll is not clamped.
            const fits =
              line === null
                ? scrollContainer.scrollHeight - scrollContainer.clientHeight >= offset
                : scrollContainer.scrollHeight >= Math.floor(instance.height) &&
                  (complete !== false ||
                    resolveFileRevealLine(
                      instance.file?.contents ?? "",
                      line,
                      undefined,
                      complete,
                    ) !== null);
            if (!fits && attempt < REVEAL_MAX_ATTEMPTS) {
              restoreScroll(attempt + 1);
            } else if (line === null) {
              scrollContainer.scrollTop = offset;
              finishRestore();
            } else {
              scrollToSavedLine(line);
            }
          });
        };
        state.cancelRestore = cancelRestore;
        // The viewer stops watching for input once it settles, a frame before the restore finishes.
        for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
          scrollContainer.addEventListener(type, cancelRestore, {
            passive: true,
            capture: true,
            signal: readerInput.signal,
          });
        }
        restoreScroll(0);
      }
    }

    if (revealLine === null && !citation?.sourceSelection) {
      // SCIENT-FORK:START — a cleared reveal stops its own frames, not the scroll restore.
      if (state.frameId !== null) {
        cancelAnimationFrame(state.frameId);
        state.frameId = null;
      }
      state.cancelGuard?.();
      // SCIENT-FORK:END
      fileContainer.style.minHeight = "";
      return;
    }

    if (!scrollContainer) return;
    // CodeView's file element is the mounted window of rows, which the viewer sizes and places.
    if (scroller === "virtualizer") {
      fileContainer.style.minHeight = `${Math.ceil(
        Math.max(instance.height, scrollContainer.clientHeight),
      )}px`;
    }

    if (state.handledRequestId === revealRequestId || state.frameId !== null) {
      return;
    }

    if (targetLine === null && contents !== undefined && complete === false) return;
    const resolveScrollTarget = (line: number): number | null => {
      const linePosition = instance.getLinePosition(line);
      if (!linePosition) return null;

      const scrollContainerRect = scrollContainer.getBoundingClientRect();
      const fileTop =
        scrollContainer.scrollTop +
        fileContainer.getBoundingClientRect().top -
        scrollContainerRect.top;
      const root = fileContainer.shadowRoot ?? fileContainer;
      const renderedLineElement = root.querySelector<HTMLElement>(`[data-line="${line}"]`);
      const renderedLineRect = renderedLineElement?.getBoundingClientRect();

      return resolveCenteredFileLineScrollTop({
        scrollTop: scrollContainer.scrollTop,
        scrollHeight: scrollContainer.scrollHeight,
        viewportTop: scrollContainerRect.top,
        viewportHeight: scrollContainer.clientHeight,
        fileTop,
        estimatedLine: linePosition,
        ...(renderedLineRect && renderedLineRect.height > 0
          ? {
              renderedLine: {
                top: renderedLineRect.top,
                height: renderedLineRect.height,
              },
            }
          : {}),
      });
    };

    const guardScrollTarget = (line: number) => {
      let framesLeft = REVEAL_GUARD_FRAMES;
      let guardFrameId: number | null = null;
      const view = scrollContainer.ownerDocument.defaultView ?? window;
      const cancelGuard = () => {
        if (guardFrameId !== null) {
          cancelAnimationFrame(guardFrameId);
          guardFrameId = null;
        }
        scrollContainer.removeEventListener("wheel", cancelGuard);
        scrollContainer.removeEventListener("touchstart", cancelGuard);
        scrollContainer.removeEventListener("pointerdown", cancelGuard, true);
        view.removeEventListener("keydown", cancelGuard, true);
        if (state.cancelGuard === cancelGuard) state.cancelGuard = null;
      };
      scrollContainer.addEventListener("wheel", cancelGuard, { passive: true });
      scrollContainer.addEventListener("touchstart", cancelGuard, { passive: true });
      // Capture gutter pointer events before Pierre stops propagation so comments can cancel the reveal
      // guard.
      scrollContainer.addEventListener("pointerdown", cancelGuard, {
        passive: true,
        capture: true,
      });
      view.addEventListener("keydown", cancelGuard, true);
      const holdTarget = () => {
        guardFrameId = null;
        framesLeft -= 1;
        if (framesLeft <= 0 || !scrollContainer.isConnected) {
          cancelGuard();
          return;
        }
        // CodeView's file element holds only its mounted rows, so only a mounted row places the line.
        const targetTop =
          scroller === "codeView" &&
          !(fileContainer.shadowRoot ?? fileContainer).querySelector(`[data-line="${line}"]`)
            ? null
            : resolveScrollTarget(line);
        if (
          targetTop !== null &&
          Math.abs(scrollContainer.scrollTop - targetTop) > REVEAL_GUARD_TOLERANCE_PX
        ) {
          scrollContainer.scrollTop = targetTop;
        }
        state.revealedScrollTop = scrollContainer.scrollTop;
        guardFrameId = requestAnimationFrame(holdTarget);
      };
      guardFrameId = requestAnimationFrame(holdTarget);
      state.cancelGuard = cancelGuard;
    };

    const scheduleReveal = (attempt: number) => {
      state.frameId = requestAnimationFrame(() => {
        state.frameId = null;
        if (state.latestRequestId !== revealRequestId || !fileContainer.isConnected) {
          return;
        }

        // Wait for contents and metrics; missing data would clamp fresh-mount reveals to line 1 and mark them
        // handled.
        const currentContents = instance.file?.contents;
        const line =
          currentContents === undefined
            ? null
            : resolveFileRevealLine(currentContents, revealLine, citation, complete);
        if (line === null && currentContents !== undefined && complete === false) return;
        const targetTop = line === null ? null : resolveScrollTarget(line);
        if (line === null || targetTop === null) {
          if (attempt < REVEAL_MAX_ATTEMPTS) scheduleReveal(attempt + 1);
          return;
        }
        updateFileLinkReveal(fileContainer, markLine ? line : null);

        state.handledRequestId = revealRequestId;
        if (scroller === "codeView") {
          // That window's geometry cannot place the line, so the viewer scrolls to it.
          // It centers its estimate of the line, and rows it mounts on arrival can still move it.
          instance.scrollToLine(line, "center", (result) => {
            if (result !== "settled") return;
            state.revealedScrollTop = scrollContainer.scrollTop;
            guardScrollTarget(line);
          });
          return;
        }
        scrollContainer.scrollTop = targetTop;
        state.revealedScrollTop = scrollContainer.scrollTop;
        guardScrollTarget(line);
      });
    };

    scheduleReveal(0);
  };
  return { onPostRender, move };
}

const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

const createFileEditor: EditorFactory<FileCommentAnnotationGroup, undefined> = (
  editorType,
  options,
  editStateKey,
) => new Editor(editorType, options, editStateKey);
// SCIENT-FORK: LaTeX returns focus to the same source editor after comparing versions.
export type FileEditor = Editor<"file", FileCommentAnnotationGroup, undefined>;

function editableFileContents(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
): FileContents {
  return {
    name: relativePath,
    contents,
    ...scientificSourceLanguageOverride(relativePath),
    cacheKey: `editor:${environmentId}:${projectFileCacheKey(cwd, relativePath, contents)}`,
  };
}

interface EditableFileSurfaceProps {
  threadRef?: ScopedThreadRef | undefined;
  onCite?: MarkdownCiteHandler | undefined;
  citationReveal?: FileCitation | undefined;
  citationBaseline?: string | undefined;
  citationRootRelativePath?: string | undefined;
  environmentId: EnvironmentId;
  projectId?: ProjectId | undefined;
  cwd: string;
  relativePath: string;
  composerDraftTarget: ScopedThreadRef | DraftId;
  contents: string;
  revision: string;
  publicationAttention?: ProjectFilePublicationAttention;
  resolvedTheme: "light" | "dark";
  revealRequestId: number;
  wordWrap: boolean;
  onPostRender: FilePostRender;
  onPendingChange: (relativePath: string, pending: boolean) => void;
  onSaveFailure: (relativePath: string, error: unknown) => void;
  onSaveConfirmed: (relativePath: string, contents: string, revision: string) => void;
  onSaveResolutionApplied: () => void;
  saveResolution: FileSaveResolution | null;
  // SCIENT-FORK: optional, as Scient's other mounts of the editor (LaTeX, compute, Markdown source) pass none.
  onEditorChange?: ((editor: FileEditor | null) => void) | undefined;
  onSelectionChange?: (range: SelectedLineRange | null) => void;
  activeLineRange?: SelectedLineRange | null;
  // SCIENT-FORK:START — what a clicked caret stands for when asking in chat.
  caretQuote?: SourceCaretQuote | undefined;
  // SCIENT-FORK:END
  retainSelectionOnBlur?: boolean;
  // SCIENT-FORK:START — a paired Markdown Source view's own view toggle. Pressing it switches
  // views with Source's caret, so it does not dismiss the selection as other presses do.
  viewToggleRef?: RefObject<HTMLElement | null> | undefined;
  // SCIENT-FORK:END
  sourceSelectionReveal?: SourceSelectionReveal | undefined;
  onEditorSelectionChange?: (selection: EditorSelection | null) => void;
  renderEditorGutterAction?: (
    getHoveredLine: () => GetHoveredLineResult<"file"> | undefined,
  ) => ReactNode;
  onRunShortcut?: (selection: EditorSelection | null) => void;
  /** Inline review comments. Selection handlers may independently suppress auto-open. */
  enableFileComments?: boolean;
  /** Compute actions stay quiet until the corresponding source line is engaged. */
  gutterUtilityVisibility?: "always" | "hover";
}

interface FileSelectionOverride {
  revealRequestId: number;
  range: SelectedLineRange | null;
}

export function EditableFileSurface(props: EditableFileSurfaceProps & { initialSource: string }) {
  const coordinator = useFileSaveCoordinator(props);
  const onContentsChange = (contents: string) => {
    setProjectFileQueryData(props.environmentId, props.cwd, props.relativePath, contents);
    coordinator.change(contents);
  };
  return (
    <DiffWorkerPoolProvider>
      <EditableFileEditor {...props} onContentsChange={onContentsChange} />
    </DiffWorkerPoolProvider>
  );
}

export function MarkdownSourceSurface({
  persistence,
  viewBinding,
  ...props
}: Omit<
  Parameters<typeof EditableFileEditor>[0],
  "contents" | "revision" | "onContentsChange" | "onSourcePatches" | "viewBinding"
> & {
  persistence: MarkdownPersistenceLease;
  /** Set when this Source view is paired with Rendered for the same document. */
  viewBinding?: MarkdownViewBinding;
}) {
  const bindings = useMarkdownSourcePersistence(persistence, viewBinding);
  return (
    <DiffWorkerPoolProvider>
      <EditableFileEditor {...props} {...bindings} />
    </DiffWorkerPoolProvider>
  );
}

export function EditableFileEditor({
  threadRef,
  onCite,
  citationReveal,
  citationBaseline,
  citationRootRelativePath,
  environmentId,
  projectId,
  cwd,
  relativePath,
  composerDraftTarget,
  contents,
  resolvedTheme,
  revealRequestId,
  wordWrap,
  onPostRender,
  onContentsChange,
  onSourcePatches,
  onSessionEdit,
  isReplaying,
  nativeHistoryGeneration = 0,
  onProjectionApplied,
  externalPersistence,
  onExternalVersionApplied,
  readAppliedVersion,
  viewBinding,
  editingBlocked = false,
  onSelectionChange,
  activeLineRange,
  // SCIENT-FORK:START — what a clicked caret stands for when asking in chat.
  caretQuote,
  // SCIENT-FORK:END
  retainSelectionOnBlur = false,
  viewToggleRef,
  sourceSelectionReveal,
  onEditorSelectionChange,
  renderEditorGutterAction,
  onRunShortcut,
  enableFileComments = true,
  gutterUtilityVisibility = "always",
  onEditorChange,
}: Omit<
  EditableFileSurfaceProps,
  | "onPendingChange"
  | "onSaveFailure"
  | "onSaveConfirmed"
  | "onSaveResolutionApplied"
  | "saveResolution"
> & {
  /** The whole edited text, for a file without a document session. */
  onContentsChange?: (source: string) => void;
  /** Exact edits for a document session; returns the accepted source, or null when refused. */
  onSourcePatches?: (patches: ReadonlyArray<DocumentSourcePatch>, heldAt?: string) => string | null;
  /** The mounted document owns history across projections of this source. */
  nativeHistoryGeneration?: number;
  onSessionEdit?:
    | ((
        lease: MarkdownPersistenceLease,
        previous: ReturnType<MarkdownPersistenceLease["getSnapshot"]>,
        source: string,
      ) => void)
    | undefined;
  /** Whether the change being made is this view's own Undo or Redo, replayed by another view. */
  isReplaying?: (() => boolean) | undefined;
  onProjectionApplied?: (source: string) => void;
  externalPersistence?: MarkdownPersistenceLease;
  onExternalVersionApplied?: (version: number) => void;
  /** The accepted version the editor's text was last taken from; null when unknown. */
  readAppliedVersion?: () => number | null;
  viewBinding?: MarkdownViewBinding;
  editingBlocked?: boolean;
}) {
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const view = useOwnerWindow();
  const gt = useGT();
  const messages = useMessages();
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const reviewComments = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.reviewComments ?? EMPTY_REVIEW_COMMENTS,
  );
  const promptCommentIds = new Set(reviewComments.map((comment) => comment.id));
  const [lineAnnotations, setLineAnnotations] = useState<FileCommentLineAnnotation[]>(() =>
    restoreFileCommentAnnotations(reviewComments, relativePath, contents),
  );
  const [selectionOverride, setSelectionOverride] = useState<FileSelectionOverride | null>(null);
  const selectedRange =
    selectionOverride?.revealRequestId === revealRequestId ? selectionOverride.range : null;
  const displayedRange = selectedRange ?? activeLineRange ?? null;
  // SCIENT-FORK:START — the line range is drawn in place, outside the editor's options.
  const drawLineRange = useScientFileLineRange(selectedRange, activeLineRange);
  // SCIENT-FORK:END
  const setSelectedRange = (range: SelectedLineRange | null) => {
    setSelectionOverride({ revealRequestId, range });
    onSelectionChange?.(range);
  };
  const surfaceRef = useRef<HTMLDivElement>(null);
  // SCIENT-FORK:START — a new native history remounts the editor under the writer's hands.
  // Its carets and its focus are carried to the replacement, or the next keys go to the page.
  const historyRemount = useRef<{
    generation: number;
    focused: boolean;
    view: ReturnType<Editor<"file", FileCommentAnnotationGroup, undefined>["getViewState"]> | null;
  }>({ generation: nativeHistoryGeneration, focused: false, view: null });
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the shown file's virtualizer, for a paired Source view to scroll with.
  const virtualFileRef = useRef<Pick<VirtualizedFile, "scrollToLine" | "cancelScroll"> | null>(
    null,
  );
  // SCIENT-FORK:END
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLElement | null>(null);
  const attachSurface = useStableCallback((element: HTMLDivElement | null) => {
    surfaceRef.current = element;
    setSurface(element);
    setScrollContainer(element?.querySelector<HTMLElement>(".file-preview-virtualizer") ?? null);
  });
  const toolbarElementRef = useRef<HTMLDivElement | null>(null);
  const [citationToolbar, setCitationToolbar] = useState<HTMLDivElement | null>(null);
  const [selectionDismissRevision, setSelectionDismissRevision] = useState(0);
  const selectionFrameRef = useRef<number | null>(null);
  const editorSelectionFrameRef = useRef<number | null>(null);
  const reportEditorSelectionRef = useRef<() => void>(() => undefined);
  const projectionAppliedRef = useRef(onProjectionApplied);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest projection callback for editor event handlers
  useLayoutEffect(() => {
    projectionAppliedRef.current = onProjectionApplied;
  });
  // SCIENT-FORK:START — Shared document lease gates retained native source history.
  const applyingExternal = useRef(false);
  // The exact source (all its line endings) an in-place projection moves the editor to.
  const projectedSource = useRef<string | null>(null);
  const projectionReady = useRef(false);
  const [restorationBlocked, setRestorationBlocked] = useState(false);
  // Undo that no longer fits the file. Markdown keeps it and pauses, since its Rich view can go on.
  const dropsUndo = !viewBinding && !isMarkdownPreviewFile(relativePath);
  const externalBindings = useRef({ externalPersistence });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest document bindings for editor event handlers
  useLayoutEffect(() => {
    externalBindings.current = { externalPersistence };
  });
  // SCIENT-FORK:END
  const [externalFile, setExternalFile] = useState(() =>
    editableFileContents(environmentId, cwd, relativePath, contents),
  );
  // SCIENT-FORK:START — track native edits between React commits as well as incoming replacements.
  const lastEditorSource = useRef({ file: externalFile, contents: externalFile.contents });
  const externalFileRef = useRef(externalFile);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shown file for editor callbacks that run outside render
  useLayoutEffect(() => {
    externalFileRef.current = externalFile;
  });
  // SCIENT-FORK:END
  // SCIENT-FORK:START — a document session's source undo belongs to the document,
  // which keeps its id across an in-place rename and across reopening the file.
  const [fileEditStateKey] = useState(() => `scient-file:${environmentId}:${cwd}:${relativePath}`);
  // A paired Markdown Source keeps no Pierre session: the document holds its text and its one
  // history, so a closed view would only hold a second copy. Its carets are kept apart
  // (`rememberSourceView`), a few numbers per document; the panel keeps its scroll offset.
  // A second view of any other file, such as the file dialog, keeps its own undo.
  const retainsUndo = use(RetainedSourceUndoContext);
  const editStateKey =
    viewBinding || !retainsUndo
      ? undefined
      : externalPersistence
        ? `scient-document:${documentIdentity(externalPersistence)}`
        : fileEditStateKey;
  // SCIENT-FORK:END
  const [editedContents, setEditedContents] = useState<string | null>(null);
  const { ready: editable, onPostRender: onEditablePostRender } =
    useEditableAfterHighlight(externalFile);
  const editorRef = useRef<Editor<"file", FileCommentAnnotationGroup, undefined> | null>(null);
  const [editor, setEditor] = useState<Editor<
    "file",
    FileCommentAnnotationGroup,
    undefined
  > | null>(null);
  // SCIENT-FORK:START — a dormant paired Source view keeps what it shows, whatever it is, and
  // never reloads: once activated it is brought to the accepted source in place (undo kept).
  const viewActive = useMarkdownViewActive(viewBinding);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — an open editor takes a new version as an edit, which keeps your place.
  // It holds the file from its creation, a frame before `onAttach`; replacing the file under it
  // in that frame would add the new version to your undo history.
  const [createdEditor, setCreatedEditor] = useState<FileEditor | null>(null);
  const createEditor: typeof createFileEditor = (editorType, options, stateKey) => {
    const created = createFileEditor(editorType, options, stateKey);
    if (created.type === "file") setCreatedEditor(created as FileEditor);
    return created;
  };
  const outsideChange = viewActive && contents !== (editedContents ?? externalFile.contents);
  // A document session can replay Undo from another view. Apply that step in
  // place, even before attachment, so it cannot close the editor during input.
  // A disk choice replaces exactly the draft on screen. Keep the editor
  // and map its caret through the replacement instead of reopening at byte zero.
  const replacingDraft =
    outsideChange &&
    dropsUndo &&
    editor !== null &&
    externalPersistence?.getSnapshot().recoverySource === (editedContents ?? externalFile.contents);
  const updatesInPlace =
    createdEditor !== null &&
    (externalPersistence === undefined || onSessionEdit !== undefined || replacingDraft);
  // `onAttach` belongs to the render that created the editor, which a newer version can follow.
  const moveToLatestSource = useStableCallback(
    (attachedEditor: FileEditor, source: string = contents) => {
      moveEditorToSource(attachedEditor, source, applyingExternal);
      // A retained editor can already show a version that came while it attached, and reports nothing.
      if (source !== externalFile.contents) {
        lastEditorSource.current = { file: externalFile, contents: source };
        setEditedContents(source);
      }
    },
  );
  const noteLatestComments = useStableCallback((attachedEditor: FileEditor) =>
    noteOpenedFileComments(attachedEditor, reviewComments, lineAnnotations),
  );
  // Until onAttach, wait for actual input before moving a retained file. An
  // intermediate read may be replaced by its saved text in the same frame,
  // and applying both versions would unnecessarily discard the writer's undo.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- guard the first editable frame before Pierre attaches
  useLayoutEffect(() => {
    if (
      !createdEditor ||
      (!updatesInPlace && !dropsUndo) ||
      !viewActive ||
      editor !== null ||
      !surface
    )
      return;
    const controller = new AbortController();
    const beforeInput = () => {
      if (!createdEditor.getFile()) return;
      controller.abort();
      noteLatestComments(createdEditor);
      // Source with native history waits for onAttach to rebase retained
      // text. It can still take input early if it already shows the draft.
      if (updatesInPlace) moveToLatestSource(createdEditor, contents);
      // Source can take input a frame before onAttach. Acknowledge
      // only the exact live projection, before Pierre delivers that edit.
      const lease = externalBindings.current.externalPersistence;
      if (!lease || (editorRef.current !== null && editorRef.current !== createdEditor)) return;
      const current = lease.getSnapshot();
      if (
        current.editingBlocked ||
        lease.getPendingInput() !== null ||
        current.draftSource !== contents ||
        normalizeSourceLineBreaks(createdEditor.getText()) !== normalizeSourceLineBreaks(contents)
      )
        return;
      editorRef.current = createdEditor;
      lastEditorSource.current = { file: externalFileRef.current, contents };
      projectionReady.current = true;
      projectionAppliedRef.current?.(contents);
    };
    for (const event of ["keydown", "beforeinput", "compositionstart", "cut", "paste", "drop"]) {
      surface.addEventListener(event, beforeInput, { capture: true, signal: controller.signal });
    }
    return () => controller.abort();
  }, [
    contents,
    createdEditor,
    dropsUndo,
    editor,
    moveToLatestSource,
    noteLatestComments,
    surface,
    updatesInPlace,
    viewActive,
  ]);
  // The version last taken from outside, in place or not; undoing back to it restores its line
  // endings.
  const [loadedSource, setLoadedSource] = useState(externalFile.contents);
  if (outsideChange && loadedSource !== contents) setLoadedSource(contents);
  // The editor keeps its own line endings, so a change of those alone leaves it and its undo as is.
  if (
    outsideChange &&
    updatesInPlace &&
    externalPersistence === undefined &&
    normalizeLineBreaks(contents) === normalizeLineBreaks(editedContents ?? externalFile.contents)
  ) {
    setEditedContents(contents);
  }
  if (outsideChange && !updatesInPlace) {
    setExternalFile(editableFileContents(environmentId, cwd, relativePath, contents));
    setEditedContents(null);
  }
  // Until the editor reports itself attached, this check stands in for the in-place one.
  if (outsideChange && !(updatesInPlace && editor !== null)) {
    // A reload from disk can remove the line a comment draft sits on; the draft would stay
    // hidden yet keep line selection and the comment button off for the whole file.
    const lastLine = Math.max(0, ...lineAnnotations.map((annotation) => annotation.lineNumber));
    const linesBefore = fileLineRange(editedContents ?? externalFile.contents, 1, lastLine);
    const linesAfter = fileLineRange(contents, 1, lastLine);
    // The next edit requotes a comment from its lines, so one whose lines the reload changed is
    // dropped. The composer is no guide here: it lacks the comment while a send is in flight.
    const isStale = (entry: FileCommentAnnotationEntry) => {
      if (entry.endLine > linesAfter.length) return true;
      if (entry.kind === "draft") return false;
      const start = entry.startLine - 1;
      return linesBefore
        .slice(start, entry.endLine)
        .some((line, index) => line !== linesAfter[start + index]);
    };
    if (lineAnnotations.some((annotation) => annotation.metadata.entries.some(isStale))) {
      setLineAnnotations(
        lineAnnotations.flatMap((annotation) => {
          const entries = annotation.metadata.entries.filter((entry) => !isStale(entry));
          return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
        }),
      );
    }
  }
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the exact source the editor shows, and its line index for mapping edits.
  const shownSourceText = useShownSourceText(externalPersistence);
  const shownSource = () =>
    lastEditorSource.current.file === externalFileRef.current
      ? lastEditorSource.current.contents
      : externalFileRef.current.contents;
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the server's editor flush names a file whose input method is composing.
  const compositionTarget = useStableCallback(
    () => externalPersistence?.target ?? { environmentId, cwd, relativePath },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the editor's composition state with the module-level flush registry
  useEffect(
    () =>
      editor ? editorCompositions.register(compositionTarget, () => editor.isComposing) : undefined,
    [editor, compositionTarget],
  );
  // SCIENT-FORK:END
  const handledSourceSelection = useRef<{ editor: typeof editor; requestId: number } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the imperative editor selection once it can reveal the requested source range
  useEffect(() => {
    if (
      !editor ||
      !sourceSelectionReveal ||
      !editable ||
      editingBlocked ||
      restorationBlocked ||
      (handledSourceSelection.current?.editor === editor &&
        handledSourceSelection.current.requestId === sourceSelectionReveal.requestId)
    )
      return;
    if (revealFileEditorSelection(editor, sourceSelectionReveal))
      handledSourceSelection.current = { editor, requestId: sourceSelectionReveal.requestId };
  }, [editor, sourceSelectionReveal, editable, editingBlocked, restorationBlocked]);
  const editorOptions: EditorOptions<"file", FileCommentAnnotationGroup, undefined> = {
    ownsVerticalViewport: true,
    // SCIENT-FORK:START — paired Markdown Source: undo and redo belong to the document's one
    // history, so Pierre keeps no stack to rebase outside edits over (any size, any overlap).
    ...(viewBinding ? { externalHistory: true } : {}),
    // SCIENT-FORK:END
    // SCIENT-FORK:START — Rebase or refuse stale source projection without dropping undo.
    onAttach: (attachedEditor) => {
      editorRef.current = attachedEditor;
      setEditor(attachedEditor);
      onEditorChange?.(attachedEditor);
      noteLatestComments(attachedEditor);
      const persistence = externalBindings.current.externalPersistence;
      projectionReady.current = persistence === undefined;
      const snapshot = persistence?.getSnapshot();
      const restored = attachedEditor.getFile();
      // Pierre retains source undo between mounts; the shared document lease
      // may have advanced in Rich while that source editor was dormant.
      if (
        persistence &&
        restored &&
        snapshot &&
        !snapshot.editingBlocked &&
        persistence.getPendingInput() === null &&
        restored.contents !== pierreForm(snapshot.draftSource)
      ) {
        const previous = restored.contents;
        // Pierre writes one line ending; a mixed-ending draft is shown in its first one.
        const current = pierreForm(snapshot.draftSource);
        const edit = minimalSourceEdit(previous, current);
        const prepare = () => attachedEditor.prepareExternalEdits(previous, [edit]);
        const prepared =
          prepare() ?? (dropsUndo ? prepareWithoutUndo(attachedEditor, prepare) : null);
        const latest = persistence.getSnapshot();
        if (
          prepared &&
          externalBindings.current.externalPersistence === persistence &&
          editorRef.current === attachedEditor &&
          latest.editVersion === snapshot.editVersion &&
          latest.draftSource === snapshot.draftSource &&
          !latest.editingBlocked &&
          persistence.getPendingInput() === null &&
          previous.slice(0, edit.start) + edit.text + previous.slice(edit.end) === current
        ) {
          applyShownSource({ applyingExternal, projectedSource }, snapshot.draftSource, prepared);
        }
      }
      // Without a document session the latest text, or your unsaved draft, wins over a retained copy.
      if (!persistence) moveToLatestSource(attachedEditor);
      const projected = attachedEditor.getFile();
      if (persistence) {
        const current = persistence.getSnapshot();
        // Equal up to line endings: Pierre shows a mixed-ending draft with one ending, and its
        // edits map back through the draft's own line table.
        projectionReady.current =
          externalBindings.current.externalPersistence === persistence &&
          editorRef.current === attachedEditor &&
          projected !== undefined &&
          normalizeSourceLineBreaks(projected.contents) ===
            normalizeSourceLineBreaks(current.draftSource);
        setRestorationBlocked(!projectionReady.current);
        if (projectionReady.current) {
          lastEditorSource.current = {
            file: externalFileRef.current,
            contents: current.draftSource,
          };
          if (current.draftSource !== externalFileRef.current.contents)
            setEditedContents(current.draftSource);
          projectionAppliedRef.current?.(current.draftSource);
          // Where this document's Source carets were when its last editor closed.
          const view = viewBinding
            ? rememberedSourceView(documentIdentity(persistence), persistence)
            : null;
          if (view !== null) attachedEditor.setViewState(view);
        }
      } else if (projected) projectionAppliedRef.current?.(projected.contents);
      const remount = historyRemount.current;
      if (remount.generation !== nativeHistoryGeneration) {
        remount.generation = nativeHistoryGeneration;
        if (remount.view) attachedEditor.setViewState(remount.view);
        const page = surfaceRef.current?.ownerDocument;
        // Focus that moved to another control stays there.
        if (remount.focused && page && (page.activeElement ?? page.body) === page.body)
          attachedEditor.focus({ preventScroll: true });
      }
      remount.view = null;
      queueMicrotask(() => externalBindings.current.externalPersistence?.resumeExternalUpdates());
    },
    // SCIENT-FORK:END
    onComplete: ({ editor: completed }) => {
      // SCIENT-FORK:START — kept for the editor a new native history mounts in its place.
      if (completed === editorRef.current) historyRemount.current.view = completed.getViewState();
      // SCIENT-FORK:END
      // SCIENT-FORK:START — a paired Source keeps where its carets were, not its text.
      const persistence = externalBindings.current.externalPersistence;
      if (viewBinding && persistence && completed === editorRef.current)
        rememberSourceView(documentIdentity(persistence), persistence, completed);
      // SCIENT-FORK:END
      editorRef.current = null;
      // SCIENT-FORK:START — a detached editor takes no in-place update.
      setEditor(null);
      setCreatedEditor(null);
      // SCIENT-FORK:END
      onEditorChange?.(null);
    },
    onFocus: () => queueMicrotask(() => reportEditorSelectionRef.current()),
  };

  // SCIENT-FORK: an open editor keeps the line ending it opened with when it takes a reload in
  // place, so the loaded text is compared without its line endings.
  const editorBaseline = normalizeLineBreaks(loadedSource);
  // A file whose endings an outside version converted is saved with its new ones.
  const loadedEnding =
    pierreForm(loadedSource) === loadedSource ? pierreLineEnding(loadedSource) : null;
  const handleEditChange = ({
    changes,
    file,
    editor: changedEditor,
    lineAnnotations: nextLineAnnotations,
  }: EditorChangeEvent<"file", FileCommentAnnotationGroup, undefined>) => {
    // SCIENT-FORK:START — Only the current, acknowledged projection may publish source edits.
    if (
      externalBindings.current.externalPersistence &&
      !applyingExternal.current &&
      (!projectionReady.current || changedEditor !== editorRef.current)
    )
      return;
    // SCIENT-FORK:END
    // SCIENT-FORK:START — Pierre also reports incoming prop replacements as edit changes.
    const previousSource =
      lastEditorSource.current.file === externalFile
        ? lastEditorSource.current.contents
        : externalFile.contents;
    // SCIENT-FORK:END
    // A mixed-EOL file reloaded from disk comes back with one line ending, which is not an edit.
    // SCIENT-FORK: compared with what the editor last showed, so an edit undone before React
    // commits still saves. No history reset: outside versions already stay out of undo.
    if (
      editedContents === null &&
      normalizeLineBreaks(file.contents) === normalizeLineBreaks(previousSource)
    )
      return;
    let nextContents: string;
    // SCIENT-FORK:START — a document session takes Pierre's changes as exact patches through the
    // source it shows, so every untouched line ending stays as it was, mixed ones included.
    if (onSourcePatches) {
      if (applyingExternal.current) {
        nextContents = projectedSource.current ?? file.contents;
      } else {
        const patches = sourcePatchesForPierreChanges(shownSourceText(previousSource), changes);
        const lease = externalBindings.current.externalPersistence;
        const previous = onSessionEdit && lease?.getSnapshot();
        const heldAt = isHolding() ? previousSource : undefined;
        const accepted = patches === null ? null : onSourcePatches(patches, heldAt);
        if (accepted !== null && previous && lease && lease.getSnapshot().draftSource === accepted)
          onSessionEdit?.(lease, previous, accepted);
        // A refused edit leaves the editor on text the document did not take: reload the
        // accepted source (Pierre's own text differs from it, which reads as an outside change).
        // After a composition that held a newer version back, that version comes in as one too.
        nextContents =
          accepted === null || patches === null || heldAt === undefined
            ? (accepted ?? file.contents)
            : applyDocumentSourcePatches(heldAt, patches);
      }
    } else {
      // The editor uses one line ending throughout. Undoing back to the loaded text must
      // restore the original line endings, including mixed ones.
      if (normalizeLineBreaks(file.contents) === editorBaseline) nextContents = loadedSource;
      else if (loadedEnding === null || pierreLineEnding(file.contents) === loadedEnding)
        nextContents = file.contents;
      else nextContents = pierreText(file.contents, loadedEnding);
    }
    // SCIENT-FORK:END
    setEditedContents(nextContents);
    // SCIENT-FORK:START — Pierre also reports incoming prop replacements as edit changes.
    lastEditorSource.current = { file: externalFile, contents: nextContents };
    if (!onSourcePatches && !applyingExternal.current && nextContents !== previousSource)
      onContentsChange?.(nextContents);
    // SCIENT-FORK:END
    if (nextLineAnnotations) {
      const editedText = changedEditor.getEditState()?.document;
      if (!editedText) return;
      const moved =
        nextLineAnnotations === lineAnnotations
          ? lineAnnotations
          : remapFileCommentAnnotations(nextLineAnnotations, lineAnnotations, changes, editedText);
      // SCIENT-FORK:START — an outside version taken in place drops the comments whose code it
      // changed, as the reload above does. Undo would bring them back with their old lines.
      if (applyingExternal.current) {
        noteChangedFileComments(
          changedEditor,
          moved,
          lineAnnotations,
          previousSource,
          nextContents,
        );
      }
      const remapped = withoutDroppedFileComments(changedEditor, moved);
      setLineAnnotations((current) =>
        current === nextLineAnnotations && remapped === moved ? current : remapped,
      );
      // SCIENT-FORK:END
      for (const annotation of remapped) {
        for (const entry of annotation.metadata.entries) {
          if (entry.kind !== "comment" || !promptCommentIds.has(entry.id)) continue;
          addReviewComment(
            composerDraftTarget,
            buildFileReviewComment({
              id: entry.id,
              filePath: relativePath,
              startLine: entry.startLine,
              endLine: entry.endLine,
              text: entry.text,
              contents: editedText,
            }),
          );
        }
      }
    }
    queueMicrotask(() => reportEditorSelectionRef.current());
  };
  // Text, offsets and version move together, or the next edit is read against the wrong text.
  const onShown = (source: string, version: number) => {
    lastEditorSource.current = { file: externalFileRef.current, contents: source };
    setEditedContents(source);
    setRestorationBlocked(false);
    onExternalVersionApplied?.(version);
  };
  const { mathInput, isHolding, onCompositionEnd, onKeyDownCapture } = useScientFileEditorBindings({
    editor,
    environmentId,
    cwd,
    relativePath,
    editingBlocked: editingBlocked || restorationBlocked,
    surfaceRef,
    externalPersistence,
    externalBindings,
    sharesHistory: onSessionEdit !== undefined,
    dropsUndo,
    isReplaying,
    applyingExternal,
    editorSelectionFrameRef,
    reportEditorSelectionRef,
    onEditorSelectionChange,
    onRunShortcut,
    outsideSource: updatesInPlace && outsideChange ? contents : null,
    // A paused Source has no editor to update in place: waiting for one would hold every refresh.
    viewActive: viewActive && !restorationBlocked,
    projectedSource,
    shownSource,
    onShown,
    onCompositionSettled: () => viewBinding?.viewSwitch.compositionEnded(),
  });
  // SCIENT-FORK:START — a paired Source view takes part in its document's view switch.
  useMarkdownSourceView({
    viewBinding,
    persistence: externalPersistence,
    editor,
    surfaceRef,
    projectionReady,
    applyingExternal,
    projectedSource,
    shownSource,
    appliedVersion: () => readAppliedVersion?.() ?? null,
    shownText: shownSourceText,
    scrollToLine: (lineNumber, align, onDone) => {
      const file = virtualFileRef.current;
      if (file === null) return null;
      file.scrollToLine(lineNumber, align, onDone);
      return () => file.cancelScroll(onDone);
    },
    onShown,
  });
  // SCIENT-FORK:END
  const readCitationBaseline = () =>
    externalBindings.current.externalPersistence?.getSnapshot().baselineSource ??
    citationBaseline ??
    contents;
  const citationReady = () => {
    const current = editorRef.current;
    const lease = externalBindings.current.externalPersistence;
    return Boolean(
      current &&
      !restorationBlocked &&
      (!lease ||
        (projectionReady.current &&
          lease.getSnapshot().draftSource === current.getText() &&
          lease.getPendingInput() === null)),
    );
  };

  const removeAnnotationEntry = (entryId: string) => {
    setSelectedRange(null);
    removeReviewComment(composerDraftTarget, entryId);
    setLineAnnotations((current) => {
      return current.flatMap((annotation) => {
        const entries = annotation.metadata.entries.filter((entry) => entry.id !== entryId);
        return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
      });
    });
  };

  const currentContents = () =>
    editorRef.current?.getText() ?? editedContents ?? externalFile.contents;

  const submitAnnotationEntry = (entryId: string, text: string) => {
    setSelectedRange(null);
    const entry = lineAnnotations
      .flatMap((annotation) => annotation.metadata.entries)
      .find((candidate) => candidate.id === entryId);
    if (entry) {
      addReviewComment(
        composerDraftTarget,
        buildFileReviewComment({
          id: entry.id,
          filePath: relativePath,
          startLine: entry.startLine,
          endLine: entry.endLine,
          text,
          contents: currentContents(),
        }),
      );
    }
    setLineAnnotations((current) =>
      current.map((annotation) => ({
        ...annotation,
        metadata: {
          entries: annotation.metadata.entries.map((annotationEntry) =>
            annotationEntry.id === entryId
              ? { ...annotationEntry, kind: "comment", text }
              : annotationEntry,
          ),
        },
      })),
    );
  };

  const quoteAnnotationEntry = (entryId: string, text: string) => {
    if (text.trim().length > 0) {
      submitAnnotationEntry(entryId, text);
      return;
    }
    // Base UI pulls focus back into a dialog whose focused element is removed, after the message
    // box took it. Blur before the first state update, which queues the removal.
    const focused = view.document.activeElement;
    if (focused instanceof HTMLElement && focused.closest(`#${FILE_PREVIEW_DIALOG_ID}`)) {
      focused.blur();
    }
    setSelectedRange(null);
    const entry = lineAnnotations
      .flatMap((annotation) => annotation.metadata.entries)
      .find((candidate) => candidate.id === entryId);
    if (entry) {
      addReviewComment(
        composerDraftTarget,
        buildFileReviewComment({
          id: entry.id,
          filePath: relativePath,
          startLine: entry.startLine,
          endLine: entry.endLine,
          text: "",
          contents: currentContents(),
        }),
      );
    }
    setLineAnnotations((current) =>
      current.flatMap((annotation) => {
        const entries = annotation.metadata.entries.filter(
          (annotationEntry) => annotationEntry.id !== entryId,
        );
        return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
      }),
    );
    if (entry) {
      dismissChatOverlaysIn(view);
    }
  };

  const beginComment = (range: SelectedLineRange) => {
    editorRef.current?.setSelections([]);
    editorRef.current?.blur();
    clearFileEditorNativeSelection(surfaceRef.current);
    const { startLine, endLine } = normalizeFileCommentRange(range);
    const draftEntry: FileCommentAnnotationEntry = {
      id: nextFileCommentId(),
      kind: "draft",
      startLine,
      endLine,
      text: "",
    };
    setLineAnnotations((current) => {
      const withoutDraft = current.flatMap((annotation) => {
        const entries = annotation.metadata.entries.filter((entry) => entry.kind !== "draft");
        return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
      });
      const existingIndex = withoutDraft.findIndex(
        (annotation) => annotation.lineNumber === endLine,
      );
      if (existingIndex < 0) {
        return [
          ...withoutDraft,
          {
            lineNumber: endLine,
            metadata: { entries: [draftEntry] },
          },
        ];
      }
      return withoutDraft.map((annotation, index) =>
        index === existingIndex
          ? {
              ...annotation,
              metadata: { entries: [...annotation.metadata.entries, draftEntry] },
            }
          : annotation,
      );
    });
  };
  const hasOpenCommentForm = lineAnnotations.some((annotation) =>
    annotation.metadata.entries.some((entry) => entry.kind === "draft"),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs selection dismissal listeners on the editor surface DOM node
  useEffect(() => {
    const root = surfaceRef.current;
    if (!root) return;
    return installFileEditorDismissal({
      root,
      editor: {
        getFile: () => editorRef.current?.getFile(),
        setSelections: (selections) => editorRef.current?.setSelections(selections),
      },
      isBlocked: () => hasOpenCommentForm,
      retainSelectionOnBlur,
      isIgnoredTarget: (event) =>
        (toolbarElementRef.current !== null &&
          event.composedPath().includes(toolbarElementRef.current)) ||
        // SCIENT-FORK: comparison controls, including the portal, belong to this editor.
        (externalBindings.current.externalPersistence?.documentId != null &&
          event
            .composedPath()
            .some(
              (node) =>
                node instanceof HTMLElement &&
                node.dataset.versionReview ===
                  externalBindings.current.externalPersistence?.documentId,
            )) ||
        // SCIENT-FORK: the switch the toggle starts reads the caret after this press.
        (viewToggleRef?.current != null && event.composedPath().includes(viewToggleRef.current)) ||
        (citationToolbar !== null && event.composedPath().includes(citationToolbar)),
      onDismiss: () => {
        setSelectedRange(null);
        if (
          toolbarElementRef.current !== null ||
          hasNonCollapsedEditorSelection(editorRef.current?.getViewState().selections)
        ) {
          setSelectionDismissRevision((value) => value + 1);
        }
      },
    });
  }, [hasOpenCommentForm, setSelectedRange, retainSelectionOnBlur, citationToolbar, viewToggleRef]);
  const resolveEditorSelection = (): ResolvedFileSelection | null => {
    const editor = editorRef.current;
    if (!editor || !scrollContainer) return null;
    const selections = editor.getViewState().selections;
    if (!hasNonCollapsedEditorSelection(selections)) return null;
    const text = currentContents();
    const lineCount = countLineBreaks(text) + 1;
    const range = resolveEditorSelectedLineRange(selections, lineCount);
    if (!range) return null;
    const shadowRoot = scrollContainer.querySelector("diffs-container")?.shadowRoot;
    if (!shadowRoot) return null;
    const bounds = scrollContainer.getBoundingClientRect();
    const overlayRects = Array.from(
      shadowRoot.querySelectorAll<HTMLElement>("[data-selection-range]"),
    ).map((element) => element.getBoundingClientRect());
    const placement =
      resolveVisibleSelectionPlacement(bounds, overlayRects) ??
      resolveMountedLineSelectionPlacement(shadowRoot, bounds, range);
    return placement ? { range, placement } : null;
  };
  const quoteSelectedRange = ({ startLine, endLine }: FileLineSelectionRange) => {
    addReviewComment(
      composerDraftTarget,
      buildFileReviewComment({
        id: nextFileCommentId(),
        filePath: relativePath,
        startLine,
        endLine,
        text: "",
        contents: currentContents(),
      }),
    );
    // The fallback toolbar also observed the selection before the citation bar took over.
    setSelectionDismissRevision((revision) => revision + 1);
    editorRef.current?.setSelections([]);
    surfaceRef.current?.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
  };
  const commentSelectedRange = ({ startLine, endLine }: FileLineSelectionRange) => {
    const range: SelectedLineRange = { start: startLine, end: endLine };
    setSelectedRange(range);
    beginComment(range);
  };
  const handleLineSelectionEnd = (range: SelectedLineRange | null) => {
    setSelectedRange(range);
    if (range && onSelectionChange === undefined && enableFileComments) {
      beginComment(range);
    }
  };
  const handleGutterUtilityClick = useStableCallback((range: SelectedLineRange) => {
    setSelectedRange(range);
    beginComment(range);
  });

  const noteLongLines = useLongLineNotes();
  const handlePostRender: FilePostRender = (fileContainer, instance, phase) => {
    noteLongLines(fileContainer);
    // SCIENT-FORK:START — the shown file's virtualizer, for a paired Source view to scroll with.
    virtualFileRef.current =
      phase !== "unmount" && instance instanceof VirtualizedFile ? instance : null;
    // SCIENT-FORK:END
    onPostRender(fileContainer, instance, phase);
    onEditablePostRender(instance.file, phase);

    if (selectionFrameRef.current !== null) {
      cancelAnimationFrame(selectionFrameRef.current);
      selectionFrameRef.current = null;
    }
    if (phase === "unmount") {
      fileContainer.removeAttribute(FILE_ACTIVE_RANGE_ATTRIBUTE);
      return;
    }

    fileContainer.toggleAttribute("data-scient-retained-selection", retainSelectionOnBlur);

    selectionFrameRef.current = requestAnimationFrame(() => {
      selectionFrameRef.current = null;
      if (!fileContainer.isConnected) return;
      // SCIENT-FORK:START — the line range is drawn in place, outside the editor's options.
      drawLineRange(fileContainer, instance);
      // SCIENT-FORK:END
    });
  };

  return (
    <EditProvider createEditor={createEditor}>
      <div
        ref={attachSurface}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        // SCIENT-FORK:START — a removed editor loses focus without being left; see historyRemount.
        onFocusCapture={() => {
          historyRemount.current.focused = true;
        }}
        onBlurCapture={(event) => {
          if (event.relatedTarget !== null || event.target.isConnected)
            historyRemount.current.focused = false;
        }}
        // SCIENT-FORK:END
        onCompositionEnd={onCompositionEnd}
        onKeyDownCapture={onKeyDownCapture}
      >
        {threadRef ? (
          <SourceCitationActions
            editor={editor}
            viewport={surface}
            target={{
              ...threadRef,
              cwd,
              path: relativePath,
              latexRootRelativePath: citationRootRelativePath,
            }}
            baseline={readCitationBaseline}
            ready={citationReady}
            onCite={onCite}
            fileActions={
              hasOpenCommentForm || outsideChange
                ? undefined
                : {
                    setToolbar: setCitationToolbar,
                    quote: () => {
                      const range = resolveEditorSelection()?.range;
                      if (range) quoteSelectedRange(range);
                    },
                    comment: enableFileComments
                      ? () => {
                          const range = resolveEditorSelection()?.range;
                          if (range) commentSelectedRange(range);
                        }
                      : undefined,
                  }
            }
            reveal={citationReveal}
            revealId={revealRequestId}
            // SCIENT-FORK:START — what a clicked caret stands for, while no lines are picked.
            caretQuote={selectedRange === null ? caretQuote : undefined}
            // SCIENT-FORK:END
          />
        ) : null}
        {/* SCIENT-FORK:START — Overleaf conflict blocks: highlighted, with a choice above each */}
        <OverleafConflictActions
          editor={editor}
          surface={surface}
          source={editedContents ?? externalFile.contents}
          disabled={!editable || editingBlocked || restorationBlocked}
        />
        {/* SCIENT-FORK:END */}
        {/* SCIENT-FORK:START — Explain source refusal without discarding retained edits. */}
        {restorationBlocked ? (
          <div role="alert" className="p-2 text-xs text-muted-foreground">
            <T>
              Source editing is paused to protect newer changes. Review the current document before
              continuing.
            </T>
          </div>
        ) : null}
        {/* SCIENT-FORK:END */}
        {/* SCIENT-FORK:START — source math input */}
        <ScientMathSourceToolbar
          mathInput={mathInput}
          editingBlocked={editingBlocked || restorationBlocked}
        />
        {/* SCIENT-FORK:END */}
        <Virtualizer
          className="file-preview-virtualizer min-h-0 flex-1 overflow-auto"
          config={{
            overscrollSize: 600,
            intersectionObserverMargin: 1200,
          }}
        >
          <File<FileCommentAnnotationGroup>
            file={externalFile}
            edit={editable && !editingBlocked && !restorationBlocked}
            key={nativeHistoryGeneration}
            {...(onSessionEdit || editStateKey === undefined
              ? {}
              : {
                  editStateKey: nativeHistoryGeneration
                    ? editStateKey + ":native:" + nativeHistoryGeneration
                    : editStateKey,
                })}
            editorOptions={editorOptions}
            onEditChange={handleEditChange}
            options={{
              disableFileHeader: true,
              enableGutterUtility:
                renderEditorGutterAction !== undefined ||
                (enableFileComments && !hasOpenCommentForm),
              enableLineSelection: !hasOpenCommentForm,
              ...(renderEditorGutterAction === undefined && enableFileComments
                ? { onGutterUtilityClick: handleGutterUtilityClick }
                : {}),
              onLineSelectionChange: setSelectedRange,
              onLineSelectionEnd: handleLineSelectionEnd,
              overflow: wordWrap ? "wrap" : "scroll",
              theme: diffThemeName,
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
              themeType: resolvedTheme,
              unsafeCSS: scientFileEditorUnsafeCss(gutterUtilityVisibility),
              onPostRender: handlePostRender,
            }}
            selectedLines={displayedRange}
            lineAnnotations={enableFileComments ? lineAnnotations : []}
            renderAnnotation={(annotation) => {
              // Sent comments stay annotated so a failed send can restore them at remapped lines.
              const entries = promptFileCommentEntries(
                annotation.metadata.entries,
                promptCommentIds,
              );
              if (entries.length === 0) return null;
              return (
                <div className="py-1">
                  {entries.map((entry) => (
                    <DiffCommentAnnotation
                      key={entry.id}
                      environmentId={environmentId}
                      projectId={projectId}
                      ownerKey={JSON.stringify([
                        environmentId,
                        composerDraftTarget,
                        relativePath,
                        entry.id,
                      ])}
                      kind={entry.kind}
                      rangeLabel={formatFileCommentRange(entry.startLine, entry.endLine, messages)}
                      text={entry.text}
                      onCancel={() => removeAnnotationEntry(entry.id)}
                      onComment={(text) => submitAnnotationEntry(entry.id, text)}
                      onDelete={() => removeAnnotationEntry(entry.id)}
                      {...(entry.kind === "draft"
                        ? {
                            secondaryAction: {
                              label: gt({
                                context: "verb, quotes selected code into the prompt",
                              })`Quote`,
                              icon: <QuoteIcon className="size-3" aria-hidden="true" />,
                              allowEmpty: true,
                              onAction: (text: string) => quoteAnnotationEntry(entry.id, text),
                            },
                          }
                        : {})}
                    />
                  ))}
                </div>
              );
            }}
            // SCIENT-FORK:START — editor action beside Add comment in the gutter
            {...scientEditorGutterUtility(
              renderEditorGutterAction,
              enableFileComments,
              handleGutterUtilityClick,
            )}
            // SCIENT-FORK:END
            className="min-h-full"
          />
        </Virtualizer>
        <FileSelectionToolbar
          container={scrollContainer}
          // SCIENT-FORK: the citation bar above hosts both sets of actions when available.
          disabled={hasOpenCommentForm || outsideChange}
          hidden={citationToolbar !== null}
          resetKey={`${externalFile.cacheKey}:${selectionDismissRevision}`}
          watchKeyboard
          toolbarElementRef={toolbarElementRef}
          resolveSelection={resolveEditorSelection}
          onQuote={quoteSelectedRange}
          {...(enableFileComments ? { onComment: commentSelectedRange } : {})}
        />
      </div>
    </EditProvider>
  );
}

/** T3's ordinary rendered preview remains authoritative for MDX. */
function RenderedMarkdownSurface({
  environmentId,
  cwd,
  relativePath,
  contents,
  revision,
  initialSource,
  publicationAttention,
  truncated,
  workspaceMutationId,
  readOnly,
  threadRef,
  onPendingChange,
  onSaveFailure,
  onSaveConfirmed,
  onSaveResolutionApplied,
  saveResolution,
}: Omit<
  EditableFileSurfaceProps,
  | "resolvedTheme"
  | "composerDraftTarget"
  | "revealLine"
  | "revealRequestId"
  | "wordWrap"
  | "onPostRender"
  | "onEditorChange"
> & {
  truncated: boolean;
  readOnly: boolean;
  threadRef: ScopedThreadRef;
  workspaceMutationId: string | null;
  initialSource: string;
}) {
  const saveCoordinator = useFileSaveCoordinator({
    enabled: !readOnly && !truncated,
    environmentId,
    cwd,
    relativePath,
    revision,
    initialSource,
    ...(publicationAttention === undefined ? {} : { publicationAttention }),
    onPendingChange,
    onSaveFailure,
    onSaveConfirmed,
    onSaveResolutionApplied,
    saveResolution,
  });
  const onTaskListChange =
    truncated || readOnly
      ? undefined
      : ({
          markerOffset,
          checked,
        }: {
          readonly markerOffset: number;
          readonly checked: boolean;
        }) => {
          const nextContents = resolveMarkdownTaskPreviewUpdate({
            markdown: saveCoordinator.getDraftSource(),
            markerOffset,
            checked,
            truncated,
          });
          if (nextContents === null) return;
          setProjectFileQueryData(environmentId, cwd, relativePath, nextContents);
          saveCoordinator.change(nextContents);
        };

  return (
    <ChunkedMarkdown
      text={contents}
      // SCIENT-FORK: Scient always renders formulas, as in ChatMarkdown.
      pieces={markdownPieces(contents, true)}
      cwd={cwd}
      relativePath={relativePath}
      threadRef={threadRef}
      workspaceMutationId={workspaceMutationId}
      onTaskListChange={onTaskListChange}
    />
  );
}

/** The view a paired document's switch is still bringing up, or null. */
function pendingMarkdownViewOf(viewSwitch: MarkdownViewSwitch | null): MarkdownViewKind | null {
  const status = viewSwitch?.getState().status;
  return status?.kind === "preparing" || status?.kind === "deferred" ? status.target : null;
}

function renderedToggleLabel(
  mode: "markdown" | "mermaid" | "html" | "table",
  rendered: boolean,
  resolve: MessageResolver,
): string {
  if (mode === "mermaid")
    return rendered ? resolve(msg("Show Mermaid source")) : resolve(msg("Show rendered diagram"));
  if (mode === "markdown")
    return rendered ? resolve(msg("Show markdown source")) : resolve(msg("Show rendered markdown"));
  if (mode === "table") return rendered ? resolve(msg("Show source")) : resolve(msg("Show table"));
  return rendered ? resolve(msg("Show HTML source")) : resolve(msg("Show rendered page"));
}

// SCIENT-FORK:START — the file list's saved state is read through usePanelFilesOpen
// SCIENT-FORK:END

export default function FilePreviewPanel(props: FilePreviewPanelProps) {
  const relativePath =
    props.attachment === undefined
      ? resolveFilePreviewPath(props.relativePath, props.cwd)
      : props.relativePath;
  const positionKey =
    props.attachment === undefined && relativePath !== null
      ? previewPositionKey(props.environmentId, props.threadRef.threadId, props.cwd, relativePath)
      : null;
  return (
    <PreviewPositionKey value={positionKey}>
      <FilePreviewPanelContent {...props} />
    </PreviewPositionKey>
  );
}

// SCIENT-FORK:START — Draft updates belong to the preview. The toolbar controls
// subscribe to their own stores, and the tree measures its row on ref attachment.
const PreviewTabHistoryButtons = memo(TabHistoryButtons);
const PreviewOverleafFileChip = memo(OverleafFileChip);

const PreviewFileExplorer = memo(function PreviewFileExplorer({
  resizable,
  ...browser
}: ComponentProps<typeof FileBrowserPanel> & { resizable: boolean }) {
  const focusEditorOnTreeRowClickOrEnter = (event: {
    nativeEvent: Event;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
  }) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.nativeEvent
      .composedPath()
      .find(
        (node): node is Element =>
          node instanceof Element && node.matches('[role="treeitem"][data-item-path]'),
      );
    const path = row?.getAttribute("data-item-path");
    if (!path || path.endsWith("/")) return;
    requestWorkspaceFocus(
      { area: "panel", selector: "[data-file-content-focus]" },
      row?.ownerDocument,
    );
  };

  return (
    <FileExplorerPane resizable={resizable}>
      <div
        className="contents"
        onClick={focusEditorOnTreeRowClickOrEnter}
        onKeyDown={(event) => {
          if (event.key === "Enter") focusEditorOnTreeRowClickOrEnter(event);
        }}
      >
        <FileBrowserPanel key={`${browser.environmentId}:${browser.cwd}`} {...browser} />
      </div>
    </FileExplorerPane>
  );
});
// SCIENT-FORK:END

function FilePreviewPanelContent({
  // SCIENT-FORK:START
  scientSurfaceId,
  // SCIENT-FORK:END
  onCiteFile,
  fileCitation,
  environmentId,
  cwd,
  projectName,
  projectId,
  relativePath: requestedPath,
  attachment,
  onAttachFile,
  threadRef,
  dialog = false,
  savePosition,
  composerDraftTarget,
  keybindings,
  availableEditors,
  openInShortcutEnabled,
  revealLine,
  revealRequestId,
  htmlPresentationRequest,
  latexPresentationRequest,
  latexRootRelativePath,
  latexSourceReveal,
  onSettleReveal,
  onOpenFile,
  onFileMoved,
  onFileRenamed,
  onOpenFileSource,
  onHtmlPresentationRequestHandled,
  onLatexPresentationRequestHandled,
  onNavigateFolder,
  folderTrail,
  onPendingChange,
  selectedFilePending,
  workspaceMutationId,
}: FilePreviewPanelProps) {
  const relativePath =
    attachment === undefined ? resolveFilePreviewPath(requestedPath, cwd) : requestedPath;
  const draft = typeof composerDraftTarget === "string";
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const quoteReadOnlySelection = (filePath: string, selection: ReadOnlySourceQuoteSelection) => {
    addReviewComment(
      composerDraftTarget,
      buildFileReviewComment({
        id: nextFileCommentId(),
        filePath,
        startLine: selection.startLine,
        endLine: selection.endLine,
        text: "",
        contents: selection.contents,
      }),
    );
  };
  const gt = useGT();
  const sizeFormat = new Intl.NumberFormat(useFormattingLocale());
  const m = useMessages();
  const { resolvedTheme } = useTheme();
  const defaultWordWrap = useClientSettings((settings) => settings.wordWrap);
  const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
  const wordWrap = wordWrapOverride ?? defaultWordWrap;
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(environmentId);
  const canRevealInFileManager = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.shellRevealInFileManager === true,
  );
  const environmentHttpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const previewAvailable = usePreviewAvailable(environmentId);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, {
    reportFailure: false,
  });
  const isVideo = relativePath !== null && isWorkspaceVideoPreviewPath(relativePath);
  const isAudioPath =
    relativePath !== null && !isVideo && isWorkspaceAudioPreviewPath(relativePath);
  const isAudio = isAudioPath && browserCanPlayAudio({ name: relativePath });
  const isImage = relativePath !== null && !isVideo && isWorkspaceImagePreviewPath(relativePath);
  const isMedia = isImage || isVideo || isAudio;
  const isPdf = relativePath !== null && isPdfPreviewFile(relativePath);
  const isDocument =
    relativePath !== null &&
    ((isAudioPath && !isAudio) ||
      binaryPreviewKind({ name: relativePath }) !== null ||
      officePreviewKind({ name: relativePath }) !== null ||
      isWorkspaceFontPreviewPath(relativePath));
  const isHtml = relativePath !== null && !isPdf && isBrowserPreviewFile(relativePath);
  // Host files do not belong to the workspace tree, even when editable.
  const isHostFile =
    attachment !== undefined || (relativePath !== null && isHostPath(relativePath));
  const fileAccess = useFilesystemReadAccess(environmentId, m);
  const { canReadFiles } = fileAccess;
  const canWriteFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const [genericPendingPaths, setPendingPaths] = useState<ReadonlySet<string>>(() => new Set());
  const {
    pendingSurfaceIds: pendingPaths,
    quietSurfaceIds: quietMarkdownPaths,
    departureOptions,
  } = useMarkdownPersistenceGuards({
    environmentId,
    cwd,
    idKind: "path",
    genericPendingIds: genericPendingPaths,
  });
  const sourcePending = relativePath !== null && pendingPaths.has(relativePath);
  const effectiveSourcePending = sourcePending || selectedFilePending;
  // SCIENT-FORK:START — a project Word file opens in its editor, unless this window chose to read or
  // Settings → Labs turned Word editing off. An open editor stays until its text is in the file.
  const wordHost = useServerConfigs().get(environmentId);
  const hostsWord = canWriteFiles && wordHost?.environment.capabilities.wordEditor === true;
  const wordKey =
    hostsWord && !isHostFile && isScientWordFile(relativePath)
      ? JSON.stringify([environmentId, threadRef.threadId, cwd, relativePath])
      : null;
  const offersWordEditor = wordKey !== null && wordHost?.settings.wordEditingEnabled !== false;
  const [readsWord, setReadsWord] = useWindowPreference(
    "scient.readWordFiles",
    false,
    Schema.Boolean,
  );
  const wantsWordEditor = offersWordEditor && !readsWord;
  /** Word files whose editor was opened here, and how often each was left for the reader. */
  const [wordVisits, setWordVisits] = useState<
    ReadonlyMap<string, { readonly open: boolean; readonly left: number }>
  >(() => new Map());
  const wordVisit = wordKey === null ? undefined : wordVisits.get(wordKey);
  if (wantsWordEditor && !wordVisit?.open)
    setWordVisits(new Map(wordVisits).set(wordKey!, { open: true, left: wordVisit?.left ?? 0 }));
  const isProjectWord = wantsWordEditor || wordVisit?.open === true;
  // A project workbook opens in its editor only where Settings → Labs has Excel editing on. An open editor stays until
  // its edits are stored.
  const hostsSheet = canWriteFiles && !isHostFile && /\.xlsx$/iu.test(relativePath ?? "");
  const offersSheetEditor = hostsSheet && wordHost?.settings.excelEditingEnabled === true;
  const [readsSheets, setReadsSheets] = useWindowPreference(
    "scient.readExcelFiles",
    false,
    Schema.Boolean,
  );
  const wantsSheetEditor = offersSheetEditor && !readsSheets;
  const [openSheets, setOpenSheets] = useState<ReadonlySet<string>>(() => new Set());
  const onSheetOpen = useStableCallback((key: string, open: boolean) =>
    setOpenSheets((all) =>
      open ? new Set(all).add(key) : new Set([...all].filter((one) => one !== key)),
    ),
  );
  const [officeModeSlot, setOfficeModeSlot] = useState<HTMLElement | null>(null);
  // SCIENT-FORK:END
  const runAfterPendingSave = usePendingSurfaceDeparture(
    pendingPaths,
    // SCIENT-FORK: Word saves by itself in a moment, which needs no notice.
    isProjectWord
      ? { ...departureOptions, quietSurfaceIds: new Set([...quietMarkdownPaths, relativePath!]) }
      : departureOptions,
  );
  // SCIENT-FORK:START
  const leftWordEditor = useStableCallback((key: string, isChosen: boolean) => {
    if (isChosen) setReadsWord(true);
    // Editing was allowed again while the save was awaited.
    else if (key === wordKey && wantsWordEditor) return;
    setWordVisits((visits) =>
      new Map(visits).set(key, { open: false, left: (visits.get(key)?.left ?? 0) + 1 }),
    );
  });
  const leaveWordEditor = useStableCallback((key: string, isChosen: boolean) =>
    runAfterPendingSave([relativePath!], () => leftWordEditor(key, isChosen)),
  );
  /** The Word file whose editor is open though this window should only read it by now. */
  const retiringWord = isProjectWord && !wantsWordEditor ? wordKey : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Settings or another tab can end Word editing behind an open editor, which goes through the save barrier like Read.
  useEffect(() => {
    if (retiringWord !== null) leaveWordEditor(retiringWord, false);
  }, [retiringWord, leaveWordEditor]);
  // SCIENT-FORK:END
  const isMarkdownPreview = relativePath ? isMarkdownPreviewFile(relativePath) : false;
  const isRichMarkdown = relativePath ? isScientMarkdownDocumentPath(relativePath) : false;
  const isMarkdownDocument = isMarkdownPreview || isRichMarkdown;
  const [podcastView, setPodcastView] = useState<{ path: string; podcast: boolean }>();
  // SCIENT-FORK:START — only a project notebook can use the cell editor.
  const isProjectNotebook = !isHostFile && isScientNotebookFile(relativePath);
  // SCIENT-FORK:END
  const {
    automaticRefreshUnavailable,
    retryRead,
    readableRevision,
    cancelReloadNotice,
    file: queriedFile,
    editBase,
    previewBinary,
    handleSaveConfirmed,
    handleSaveFailure,
    handleSaveRefusalRestored,
    handleSaveResolutionApplied,
    reloadNotice,
    requestManualReload,
    requestOverwrite,
    requestRetrySave,
    resolveReloadNotice,
    saveError,
    saveResolution,
    saveRetryReady,
    viewerRefreshKey,
    manualReloadKey,
  } = useWorkspaceFileRefresh({
    environmentId,
    cwd,
    relativePath,
    // Read every workspace path so a chat link to a directory can be
    // distinguished from a media or PDF file before choosing a preview.
    // SCIENT-FORK:START — a project notebook loads cell by cell from the server, never as text.
    loadAsText: attachment === undefined && !isProjectNotebook,
    // SCIENT-FORK:END
    sourcePending: effectiveSourcePending,
    workspaceMutationId,
    watchChanges: attachment === undefined && !quietMarkdownPaths.has(relativePath ?? ""),
  });
  // Warm code only for an intended workspace Visual open. The normal
  // file result still owns read-only, missing and truncated-file routing.
  const pendingLatexPath =
    relativePath &&
    !isHostFile &&
    canReadFiles &&
    canWriteFiles &&
    !fileAccess.isPending &&
    queriedFile.isPending &&
    queriedFile.data === null &&
    !queriedFile.error &&
    isLatexPreviewFile(relativePath)
      ? relativePath
      : null;
  const requestedLatexMode = latexPresentationRequest?.mode;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Preload the Visual module for the requested file mode.
  useEffect(() => {
    if (pendingLatexPath && intendsLatexVisual(requestedLatexMode, revealLine))
      preloadLatexVisual();
  }, [pendingLatexPath, requestedLatexMode, revealLine]);
  // SCIENT-FORK:START — require explicit admission from the host, including on older servers.
  const externalEditor =
    isHostFile &&
    attachment === undefined &&
    // Keep an admitted draft and its conflict UI mounted through deletion or lost access.
    (sourcePending ||
      (canWriteFiles &&
        queriedFile.authoritativeData?.outsideWorkspace === true &&
        queriedFile.authoritativeData.readOnly === false));
  const usesDocumentSession =
    relativePath !== null &&
    ((isRichMarkdown && (!isHostFile || externalEditor)) ||
      (!isHostFile &&
        documentSessionIsCurrent &&
        (isLatexPreviewFile(relativePath) || /\.bib$/i.test(relativePath))));
  // SCIENT-FORK:END
  const sessionWatch = useSessionFileWatch(
    environmentId,
    cwd,
    relativePath,
    relativePath !== null && quietMarkdownPaths.has(relativePath),
  );
  const [fileRefreshRevision, setFileRefreshRevision] = useState(0);
  // SCIENT-FORK:START — manual and watched refreshes reach retained image and PDF viewers.
  const retainedViewerRefreshKey = viewerRefreshKey + fileRefreshRevision;
  // SCIENT-FORK:END
  // Folder links fail file reads; retain mutation refresh to detect conversion to files. Host folders own
  // roots; folderTrail keeps descendants.
  const breadcrumbPath =
    attachment !== undefined ? null : (relativePath ?? (folderTrail === undefined ? null : ""));
  // Reset crumbs when a host trail reaches the workspace root and no longer passes through the current path.
  const breadcrumbTrail =
    breadcrumbPath === null ? null : retainedBreadcrumbTrail(folderTrail, breadcrumbPath);
  // A trail implies a folder before reads settle, preventing file-preview flashes while navigating up.
  const isFolder =
    attachment === undefined &&
    (queriedFile.isNotFile ||
      (folderTrail !== undefined && queriedFile.data === null && queriedFile.error === null));
  const hostFolderPath = isFolder && isHostFile ? relativePath : null;
  // A chat-linked folder reads as a file until its read settles, and a trail only implies a folder.
  const fileManagerAction = fileManagerActionForPath({
    isFolder: relativePath === null || queriedFile.isNotFile,
    isSettled: queriedFile.data !== null || queriedFile.error !== null,
    canReveal: canRevealInFileManager,
  });
  // Everything preview-related keys off previewPath; a folder has no preview.
  const previewPath = isFolder ? null : relativePath;
  const [selectedFiles, setSelectedFiles] = useState<readonly string[]>([]);
  const [savingFiles, setSavingFiles] = useState<readonly string[] | null>(null);
  const downloadFile = useFileDownload(environmentId);
  const count = selectedFiles.length;
  // SCIENT-FORK:START — single files still save through their document or source editor.
  const saveSelection =
    downloadFile && count > (previewPath === null ? 0 : 1)
      ? () => downloadFile(hostFolderPath ?? cwd, selectedFiles)
      : null;
  // SCIENT-FORK:END
  // SCIENT-FORK:START — a workspace file's crumbs are Scient's picker; see the subheader
  const scientCrumbPath =
    !isHostFile && folderTrail === undefined && breadcrumbPath ? breadcrumbPath : null;
  // SCIENT-FORK:END
  // SCIENT-FORK:START — one switch, the tab strip's Files button, serves every tab and
  // every kind of file, PDFs included
  const [explorerOpen] = usePanelFilesOpen();
  const shelfParked = useShelfParked();
  const effectiveExplorerOpen = isFolder || (explorerOpen && !dialog);
  // SCIENT-FORK:END
  const [documentActionsSlot, setDocumentActionsSlot] = useState<HTMLElement | null>(null);
  const showExplorer = shouldShowFileExplorer({
    relativePath: previewPath,
    explorerOpen: effectiveExplorerOpen,
    attachmentOpen: attachment !== undefined,
  });
  const [renderMarkdownPreferred, setRenderMarkdownPreferred] = useWindowPreference(
    dialog ? RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY : RENDER_MARKDOWN_STORAGE_KEY,
    dialog || SCIENT_DEFAULT_RENDER_MARKDOWN,
    Schema.Boolean,
  );
  const [renderBrowserFilePreferred, setRenderBrowserFilePreferred] = useWindowPreference(
    RENDER_BROWSER_FILE_STORAGE_KEY,
    true,
    Schema.Boolean,
  );
  const [renderTablePreferred, setRenderTablePreferred] = useWindowPreference(
    RENDER_TABLE_STORAGE_KEY,
    true,
    Schema.Boolean,
  );
  // Reveal ids restart at one per file; pair with the path so dismissal cannot swallow another file's reveal.
  const [handledReveal, setHandledReveal] = useState<{ path: string; requestId: number } | null>(
    null,
  );
  const breadcrumbRef = useRef<HTMLDivElement>(null);
  const isMermaid = previewPath !== null && /\.(mmd|mermaid)$/i.test(previewPath);
  const [renderMermaidPreferred, setRenderMermaidPreferred] = useWindowPreference(
    "t3code.renderMermaid",
    true,
    Schema.Boolean,
  );
  const computeSourceLanguage =
    previewPath === null ? null : computeSourceLanguageForPath(previewPath);
  const computeContextId =
    previewPath === null || computeSourceLanguage === null
      ? null
      : computeFileContextId({
          environmentId,
          threadId: threadRef.threadId,
          cwd,
          relativePath: previewPath,
        });
  const revealHandled =
    revealLine === null ||
    (handledReveal?.path === relativePath && handledReveal.requestId === revealRequestId);
  const [dismissedCitationReveal, setDismissedCitationReveal] = useState<number | null>(null);
  const citationRevealActive =
    fileCitation !== undefined && dismissedCitationReveal !== revealRequestId;
  const markdownRenderable =
    isMarkdownDocument &&
    // SCIENT-FORK: an editing session older code built (a hot reload) shows Source until a reload.
    (documentSessionIsCurrent || !isRichMarkdown) &&
    (queriedFile.data?.byteLength ?? 0) <= FULL_TEXT_MAX_BYTES;
  const renderMarkdown =
    markdownRenderable &&
    !(citationRevealActive && fileCitation?.sourceSelection) &&
    resolveMarkdownRenderedState(renderMarkdownPreferred, citationRevealActive, revealHandled);
  const requestedHtmlMode =
    htmlPresentationRequest?.id === revealRequestId ? htmlPresentationRequest.mode : null;
  const renderBrowserFile =
    isHtml &&
    resolveHtmlRenderedState(renderBrowserFilePreferred, requestedHtmlMode) &&
    revealHandled;
  const renderMermaid =
    isMermaid && renderMermaidPreferred && revealHandled && !citationRevealActive;
  const rendered = isMermaid
    ? renderMermaid
    : isMarkdownDocument
      ? renderMarkdown
      : isHtml
        ? renderBrowserFile
        : false;
  const tableDelimiter =
    previewPath && attachment === undefined ? filePreviewDelimiter({ name: previewPath }) : null;
  // SCIENT-FORK:START — saved data views share the table presentation with delimited files.
  const savedView = useSavedDataViewPreview(
    isHostFile ? null : previewPath,
    queriedFile.authoritativeData?.contents,
    runAfterPendingSave,
  );
  const hasTablePreview = tableDelimiter !== null || savedView !== null;
  const renderTable =
    (savedView?.rendered ?? (tableDelimiter !== null && renderTablePreferred)) &&
    revealHandled &&
    !(citationRevealActive && fileCitation?.sourceSelection);
  const renderedMode = isMermaid
    ? ("mermaid" as const)
    : isMarkdownDocument
      ? ("markdown" as const)
      : hasTablePreview
        ? ("table" as const)
        : isHtml
          ? ("html" as const)
          : null;
  // SCIENT-FORK:START — a paired Markdown document's toggle shows the view that has input, which
  // changes only once the other view is ready (a switch never waits for a save).
  const [markdownViewSwitch, setMarkdownViewSwitch] = useState<MarkdownViewSwitch | null>(null);
  const pairedMarkdownView = useSyncExternalStore(
    markdownViewSwitch?.subscribe ?? noMarkdownViewSubscription,
    () => markdownViewSwitch?.getState().active ?? null,
  );
  // The view a switch is still preparing; pressing the toggle again gives it up.
  const pendingMarkdownView = useSyncExternalStore(
    markdownViewSwitch?.subscribe ?? noMarkdownViewSubscription,
    () => pendingMarkdownViewOf(markdownViewSwitch),
  );
  // SCIENT-FORK:END
  // Paired views: the panel's chrome follows the view that has input, which a held, failed or
  // still-preparing request leaves where it was.
  const showsRenderedMarkdown =
    isMarkdownDocument && pairedMarkdownView !== null
      ? pairedMarkdownView === "rendered"
      : renderMarkdown;
  const surfaceRendered = hasTablePreview
    ? renderTable
    : isMarkdownDocument
      ? showsRenderedMarkdown
      : rendered;
  // SCIENT-FORK:END
  // A denied read is explained in terms of the computer that holds the file.
  const hostOs =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.platform.os ?? null;
  const {
    lease: markdownLease,
    snapshot: markdownSnapshot,
    admissionError,
    retryAdmission,
  } = useMarkdownPersistenceLease({
    target:
      usesDocumentSession && relativePath !== null ? { environmentId, cwd, relativePath } : null,
    authoritativeSnapshot: queriedFile.authoritativeData,
    authoritativeReadError: queriedFile.readError,
    onAttentionResolved: () => handleSaveResolutionApplied(),
    workspaceMutationId,
    // The dialog can show the same document as the panel behind it; both follow a rename.
    viewGroup:
      relativePath !== null && isScientMarkdownDocumentPath(relativePath)
        ? markdownViewGroup(scopedThreadKey(threadRef))
        : undefined,
    onMoved: (from, to) =>
      setHandledReveal((current) => (current?.path === from ? { ...current, path: to } : current)),
  });
  // SCIENT-FORK:START — a document session's draft is the displayed file
  const { markdownRefreshFailure, markdownRefreshCopy, file } = scientDocumentSessionFile(
    queriedFile,
    markdownSnapshot,
    relativePath,
    hostOs,
    m,
  );
  // SCIENT-FORK:START — saved episodes are Markdown in Podcasts/ whose front matter is a podcast.
  const isPodcastDocument =
    attachment === undefined &&
    !isHostFile &&
    relativePath !== null &&
    (relativePath.toLowerCase().endsWith(".podcast.md") ||
      (/^Podcasts\/[^/]+\.md$/iu.test(relativePath) &&
        file.data !== null &&
        readPodcastDocument(file.data.contents) !== undefined));
  const showPodcast =
    isPodcastDocument &&
    (podcastView && podcastView.path === relativePath
      ? podcastView.podcast
      : fileCitation === undefined && revealLine === null);
  // SCIENT-FORK:END
  const compiledRevealRevision =
    latexSourceReveal?.id === revealRequestId ? latexSourceReveal.revision : null;
  const [rejectedCompiledReveal, setRejectedCompiledReveal] = useState<number | null>(null);
  const compiledRevealCurrent =
    compiledRevealRevision === null ||
    (file.data?.revision === compiledRevealRevision &&
      !file.data.truncated &&
      !effectiveSourcePending &&
      !queriedFile.isPending &&
      (!usesDocumentSession ||
        markdownLease !== null ||
        queriedFile.authoritativeData?.readOnly === true) &&
      queriedFile.readError === null &&
      (markdownSnapshot === null ||
        (!markdownSnapshot.pending &&
          !markdownSnapshot.reading &&
          !markdownSnapshot.currentMissing &&
          markdownSnapshot.error === null &&
          markdownSnapshot.conflict === null &&
          markdownSnapshot.draftSource === markdownSnapshot.baselineSource &&
          markdownSnapshot.baselineRevision === compiledRevealRevision)));
  const currentRevealLine =
    compiledRevealCurrent && rejectedCompiledReveal !== revealRequestId ? revealLine : null;
  // Once the loaded source is known not to be the compiled one, this request
  // stays unrevealed even if a later read matches.
  if (
    compiledRevealRevision !== null &&
    file.data !== null &&
    !queriedFile.isPending &&
    !markdownSnapshot?.reading &&
    (!usesDocumentSession ||
      markdownLease !== null ||
      queriedFile.authoritativeData?.readOnly === true) &&
    !compiledRevealCurrent &&
    rejectedCompiledReveal !== revealRequestId
  )
    setRejectedCompiledReveal(revealRequestId);
  // SCIENT-FORK:END
  // Document and binary file previews render their own actions, including the rendered toggle.
  const rendersDocumentPreview = !isMedia && !renderBrowserFile && (isDocument || previewBinary);
  // SCIENT-FORK:START — a delimited data file's table is Scient's data grid, which the panel's
  // toggle swaps in like HTML's browser preview, so the panel keeps that toggle.
  const panelChoosesDocumentView =
    isHtml || (tableDelimiter !== null && previewPath !== null && isScientDataFile(previewPath));
  const canToggleRenderedForSurface =
    previewPath !== null &&
    attachment === undefined &&
    renderedMode !== null &&
    (panelChoosesDocumentView || !rendersDocumentPreview) &&
    (!isMarkdownDocument || markdownRenderable) &&
    !(savedView !== null && surfaceRendered);
  // SCIENT-FORK:END
  // Rendered documents and media own their layout. Word wrap only applies to
  // the raw text surfaces that feed the Pierre file renderer/editor.
  const showsRawText =
    previewPath !== null &&
    file.data !== null &&
    !(isMarkdownDocument && showsRenderedMarkdown) &&
    !(tableDelimiter && renderTable) &&
    !renderBrowserFile &&
    !isMedia &&
    !isPdf &&
    !isDocument &&
    !renderMermaid;
  const copyableContents =
    previewPath !== null &&
    !isMedia &&
    !isDocument &&
    !isPdf &&
    file.data &&
    !file.data.truncated &&
    file.data.contents.length > 0
      ? file.data.contents
      : null;
  const showsLargeText =
    previewPath !== null &&
    attachment === undefined &&
    !isMedia &&
    // SCIENT-FORK: Scient's PDF viewer owns PDFs.
    !isPdf &&
    !renderBrowserFile &&
    !isDocument &&
    !renderMermaid &&
    file.data?.truncated === true &&
    // SCIENT-FORK: some sources keep their bounded view.
    !keepsBoundedSourceView(
      previewPath,
      citationRevealActive,
      relativePath !== null && !isHostFile && !file.data.outsideWorkspace && markdownLease === null,
    );
  const copyLargeText = useRef<(() => Promise<string>) | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const { copyToClipboard, isCopied: hasCopied } = useCopyToClipboard<string>({
    target: namedClipboardTarget(previewPath ?? ""),
    onCopy: setCopiedPath,
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: gt`Could not copy file`,
        description: thrownErrorMessage(error, m) ?? error.message,
      }),
  });
  const isCopied = hasCopied && copiedPath === previewPath;
  const awaitingMarkdownLease =
    usesDocumentSession &&
    markdownLease === null &&
    queriedFile.authoritativeData !== null &&
    !queriedFile.authoritativeData.truncated &&
    !queriedFile.authoritativeData.readOnly;
  const applyMarkdownViewChange = (pressed: boolean) => {
    const next = markdownViewTransition(pressed, relativePath, revealRequestId);
    setDismissedCitationReveal(next.dismissedCitationReveal);
    setRenderMarkdownPreferred(next.preferred);
    setHandledReveal(next.handledReveal);
  };
  // SCIENT-FORK:START — Rendered and Source are two views of one editing session: switching
  // neither saves nor waits.
  const pairsMarkdownViews =
    isRichMarkdown && markdownLease !== null && file.data !== null && markdownRenderable;
  // SCIENT-FORK:END
  // The panel's own view toggle, which a paired Source view does not dismiss its caret for.
  const markdownViewToggleRef = useRef<HTMLSpanElement | null>(null);
  const handleRenderMarkdownChange = (pressed: boolean) => {
    // SCIENT-FORK:START
    if (pairsMarkdownViews && markdownViewSwitch !== null) {
      markdownViewSwitch.request(pressed ? "rendered" : "source");
      return;
    }
    // SCIENT-FORK:END
    const apply = () => applyMarkdownViewChange(pressed);
    if (relativePath === null) {
      apply();
      return;
    }
    runAfterPendingSave([relativePath], apply);
  };
  const contentFocusRef = useRef<HTMLDivElement>(null);
  const fileEditorRef = useRef<FileEditor | null>(null);
  // SCIENT-FORK: each surface knows which caret can resume after a draft choice.
  const renderedReviewCaret = useRef<(() => boolean) | null>(null);
  const latexReviewCaret = useRef<(() => boolean) | null>(null);
  const focusEditorFromContent = () => {
    const editor = fileEditorRef.current;
    const content = contentFocusRef.current;
    if (!editor || content === null || content.ownerDocument.activeElement !== content) return;
    // SCIENT-FORK: a caret placed on entry is not a review return point.
    focusFileEditorFromPanel(editor, revealLine);
  };
  const handleEditorChange = (editor: FileEditor | null) => {
    fileEditorRef.current = editor;
    focusEditorFromContent();
  };
  const handleEditorChangeStable = useStableCallback(handleEditorChange);
  // SCIENT-FORK:START — rendered beside a source editor, or a loading view that may become one,
  // which Scient's surface chain picks. Panel focus lands here and passes to the editor once it
  // attaches. sr-only keeps the 1px box workspace focus needs, and clips it so clicks in the file
  // never reach it. The hand-off waits a microtask: workspace focus checks that focus stayed here.
  const contentFocus = (
    <div
      ref={contentFocusRef}
      tabIndex={-1}
      data-workspace-focus-default
      data-file-content-focus
      aria-label={gt`File contents`}
      className="sr-only"
      onFocus={() => queueMicrotask(focusEditorFromContent)}
    />
  );
  // Each branch is this fragment, so the target stays mounted from loading to editor; its slot
  // stays when it is left out, so the surface beside it is not remounted.
  const withContentFocus = (surface: ReactNode, mayOpenEditor = true) => (
    <>
      {mayOpenEditor ? contentFocus : null}
      {surface}
    </>
  );
  const computeShowsEditor = useComputeFilePresentationStore(
    (state) =>
      computeContextId === null || state.presentations[computeContextId]?.view !== "results",
  );
  const loadingMayOpenEditor =
    !isHostFile &&
    canWriteFiles &&
    !rendered &&
    !(tableDelimiter && renderTable) &&
    computeShowsEditor;
  // SCIENT-FORK:END
  const preferMarkdown = useStableCallback(() => setRenderMarkdownPreferred(true));
  const openFilePreview = (path: string) => {
    // Keep the departure tied to the file from which the preview was requested.
    const open = () => {
      preferMarkdown();
      onOpenFile(path);
    };
    if (relativePath === null) open();
    else runAfterPendingSave([relativePath], open);
  };
  const refreshSelectedFile = useStableCallback(() => {
    if (!isDocument && !isPdf && !isMedia) file.refresh();
    setFileRefreshRevision((value) => value + 1);
  });
  const handleRenderedChange = (pressed: boolean) => {
    // The local flag resets on remount; settle the stored reveal so the choice sticks.
    if (pressed && requestedPath !== null && attachment === undefined) {
      if (onSettleReveal) {
        onSettleReveal(requestedPath, revealRequestId);
      } else if (!dialog) {
        useRightPanelStore.getState().settleFileReveal(threadRef, requestedPath, revealRequestId);
      }
    }
    if (isMermaid) {
      const apply = () => {
        setRenderMermaidPreferred(pressed);
        setDismissedCitationReveal(revealRequestId);
        setHandledReveal(
          pressed && relativePath !== null
            ? { path: relativePath, requestId: revealRequestId }
            : null,
        );
      };
      if (relativePath === null) apply();
      else runAfterPendingSave([relativePath], apply);
      return;
    }
    if (isMarkdownDocument) {
      handleRenderMarkdownChange(pressed);
      return;
    }
    // SCIENT-FORK:START — wait for the saved query before switching presentation.
    if (savedView !== null) {
      savedView.setRendered(pressed, () =>
        setHandledReveal(pressed ? { path: savedView.path, requestId: revealRequestId } : null),
      );
      return;
    }
    // SCIENT-FORK:END
    if (tableDelimiter !== null) {
      setRenderTablePreferred(pressed);
      setHandledReveal(
        pressed && relativePath !== null
          ? { path: relativePath, requestId: revealRequestId }
          : null,
      );
      return;
    }
    if (!isHtml) return;
    if (relativePath !== null && htmlPresentationRequest !== null) {
      onHtmlPresentationRequestHandled(relativePath, htmlPresentationRequest);
    }
    setRenderBrowserFilePreferred(pressed);
    setHandledReveal(
      pressed && relativePath !== null ? { path: relativePath, requestId: revealRequestId } : null,
    );
  };
  const canOpenInBrowser =
    canOperatePreview &&
    previewPath !== null &&
    attachment === undefined &&
    !isVideo &&
    previewAvailable &&
    isBrowserPreviewFile(previewPath);
  // Navigating up preserves the file tab; retain the trail's path spelling to find its folder tab.
  const navigateToFolder = (crumbPath: string) => {
    const path =
      breadcrumbTrail !== null && breadcrumbPathOf(breadcrumbTrail) === crumbPath
        ? breadcrumbTrail
        : crumbPath;
    onNavigateFolder(path, retainedBreadcrumbTrail(breadcrumbTrail ?? undefined, path), !isFolder);
  };
  const absolutePath =
    breadcrumbPath === ""
      ? cwd
      : relativePath && attachment === undefined
        ? workspaceFileHostPath(relativePath, cwd)
        : null;
  // SCIENT-FORK:START — the grid reports its own coverage, independent of the source text read.
  const showDataGrid =
    relativePath !== null &&
    absolutePath !== null &&
    attachment === undefined &&
    (isScientDataFile(relativePath) || savedView !== null) &&
    (!hasTablePreview || renderTable);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — missing-file choices, read failure and save a copy
  const { missingFile, canSaveCopy, handleSaveCopy, readFailure, blockingReadFailure } =
    useScientFileReadRecovery({
      environmentId,
      cwd,
      relativePath,
      attachment,
      isHostFile,
      isDirectory: isFolder,
      absolutePath,
      environmentHttpBaseUrl,
      file,
      markdownRefreshFailure,
      hostOs,
      requestManualReload,
      onOpenFile,
    });
  // Any workspace file can be renamed from its name in the header. A file the
  // editor holds is renamed only at the revision it last read; a file the app
  // cannot read whole (media, PDF, other binary, or truncated) has no such
  // revision and is renamed as it is.
  const [latexProtection, setLatexProtection] = useState<LatexFileProtection | null>(null);
  const [latexRename, setLatexRename] = useState<LatexRenameContext | null>(null);
  const canRenameFile =
    relativePath !== null &&
    !isHostFile &&
    !isFolder &&
    canWriteFiles &&
    file.data?.readOnly !== true &&
    file.data?.outsideWorkspace !== true;
  const renameRevision =
    file.data && !file.data.truncated
      ? (markdownSnapshot?.baselineRevision ?? file.data.revision)
      : null;
  const [renamingInPlace, setRenamingInPlace] = useState(false);
  const renamePendingRef = useRef(effectiveSourcePending);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest pending-source state for the async rename handler
  useLayoutEffect(() => {
    renamePendingRef.current = effectiveSourcePending;
  });
  // A document session holds its own barrier; a file saved by this panel is
  // held here: nothing pending when the rename starts, no edits until it ends.
  const holdPanelFileForRename = () => {
    if (renamePendingRef.current) return null;
    setRenamingInPlace(true);
    return () => setRenamingInPlace(false);
  };
  const renameDisabled =
    effectiveSourcePending ||
    (latexRename?.blocked ?? false) ||
    (file.data === null && file.failure !== "binary_file");
  const { onPostRender: fileLineReveal, move: moveFileLineReveal } = useFileLineReveal(
    relativePath,
    currentRevealLine,
    revealRequestId,
    citationRevealActive ? fileCitation : undefined,
    true,
    (path) => previewPositionKey(environmentId, threadRef.threadId, cwd, path),
    savePosition,
  );
  // Mounting the file read under the workspace mutation id refetches it after each mutation.
  useAtomMount(
    canReadFiles &&
      attachment === undefined &&
      relativePath !== null &&
      // Skip mutation reads for media and documents; folders still detect conversion to files.
      (isFolder || (!isMedia && !isPdf && !isDocument)) &&
      !selectedFilePending
      ? revisionedQuery(
          getProjectFileQueryAtom(environmentId, cwd, relativePath),
          workspaceMutationId,
        )
      : NO_FILE_REVISION_ATOM,
  );
  // SCIENT-FORK:START — an open Markdown document renames in place, keeping its editor
  const { moveInPlace, surfaceGeneration } = useInPlaceRename({
    threadRef,
    environmentId,
    cwd,
    relativePath,
    lease: markdownLease,
    // Markdown; and a LaTeX document just started from the Documents menu,
    // while its surface says its editors can follow. Everything else keeps
    // the ordinary rename.
    canMove: (from, to) =>
      (isScientMarkdownDocumentPath(from) && isScientMarkdownDocumentPath(to)) ||
      (isLatexPreviewFile(from) &&
        /\.tex$/iu.test(to) &&
        latexRename?.movable === true &&
        newDocuments.get({ environmentId, cwd, relativePath: from }) !== null),
    // Visual drafts still stored under the old name (being confirmed, or parked
    // recovery) would be left behind; wait for them. Unreadable counts as busy.
    sourceBusy: (from) =>
      isLatexPreviewFile(from) &&
      pathHasLeftoverDrafts({ environmentId, cwd, relativePath: from }, true),
    // Drafts left at the new name by an earlier file would be offered as this
    // document's recovery, or overwritten. Unreadable counts as occupied.
    destinationStorageFree: (to) =>
      !isLatexPreviewFile(to) ||
      !pathHasLeftoverDrafts({ environmentId, cwd, relativePath: to }, true),
    reopen: (from, to) =>
      applyScientFileRename({
        environmentId,
        cwd,
        relativePath: from,
        usesDocumentSession,
        destinationRelativePath: to,
        onFileRenamed,
      }),
    moveTab: (from, to) => (onFileMoved ?? onFileRenamed)(from, to),
    moveViewState: (from, to) => {
      templateEdits.move(
        { environmentId, cwd, relativePath: from },
        { environmentId, cwd, relativePath: to },
      );
      moveFileLineReveal(from, to);
    },
  });
  const documentSurfaceKey = markdownLease
    ? `${documentIdentity(markdownLease)}:${surfaceGeneration}`
    : relativePath;
  // SCIENT-FORK:END
  // A document started from the Documents menu: its template row, then its one rename.
  const newDocument = useNewDocument({
    environmentId,
    cwd,
    relativePath,
    lease: markdownLease,
    snapshot: markdownSnapshot ?? null,
    renameDisabled,
    ...(moveInPlace ? { moveInPlace } : {}),
    canMoveInPlace:
      relativePath !== null &&
      (isRichMarkdown || (isLatexPreviewFile(relativePath) && latexRename?.movable === true)),
    onRenamed: (from, destinationRelativePath) => {
      applyScientFileRename({
        environmentId,
        cwd,
        // The document Scient moved, even if another now shows in this panel.
        relativePath: from,
        usesDocumentSession,
        destinationRelativePath,
        onFileRenamed,
      });
    },
  });
  // A LaTeX document's own exports, published by its surface.
  const [latexDownloads, setLatexDownloads] = useState<DocumentDownloadActions | null>(null);
  // SCIENT-FORK:END
  const pdfSource = workspacePdfSourceForPreview({
    absolutePath,
    environmentId,
    relativePath,
    threadId: threadRef.threadId,
    workspaceRoot: cwd,
  });
  // SCIENT-FORK:START — what a document or binary preview loads; ScientFileRevisionBoundary checks it.
  const documentAsset =
    relativePath && absolutePath
      ? {
          environmentId,
          resource: isDocument
            ? workspaceViewerAssetResource(
                { draft, threadRef, workspaceRoot: cwd, absolutePath, relativePath },
                "workspace-file",
              )
            : {
                _tag: "media-file" as const,
                threadId: threadRef.threadId,
                path: absolutePath,
                disposition: "attachment" as const,
              },
        }
      : null;
  // A document's view stays hidden after it is left (ScientDocumentShelf); a reload asked while
  // another file showed is not its own.
  const documentShelfKey = `${environmentId}:${absolutePath ?? ""}`;
  const documentReloads = useChangesWhileShown(
    documentShelfKey,
    `${manualReloadKey}:${fileRefreshRevision}`,
  );
  // SCIENT-FORK:END
  const handlePendingChange = (path: string, pending: boolean) => {
    // An edited preview tab is kept, so the next preview does not replace it.
    if (pending) useRightPanelStore.getState().keepFile(threadRef, path);
    setPendingPaths((current) => {
      const next = new Set(current);
      if (pending) next.add(path);
      else next.delete(path);
      return next;
    });
    onPendingChange(path, pending);
  };
  // SCIENT-FORK: what another writer cannot save must not hold this window once its editor was left
  // for the reader, which shows no notice about it. What this window wrote always holds it.
  const handleWordPendingChange = useStableCallback(
    (path: string, pending: boolean, isOurs: boolean) => {
      const key = JSON.stringify([environmentId, threadRef.threadId, cwd, path]);
      handlePendingChange(path, pending && (isOurs || wordVisits.get(key)?.open === true));
    },
  );
  const genericSaveEnabled =
    !usesDocumentSession &&
    !isDocument &&
    (!isHostFile || externalEditor) &&
    !isFolder &&
    attachment === undefined &&
    relativePath !== null &&
    ((isHostFile && sourcePending) ||
      (editBase !== null && !editBase.truncated && !editBase.readOnly) ||
      queriedFile.failureReason === "not_found");
  const genericSaveCoordinator = useFileSaveCoordinator({
    enabled: genericSaveEnabled,
    environmentId,
    cwd,
    relativePath: relativePath ?? "",
    revision: editBase?.revision ?? "",
    initialSource: editBase?.contents ?? "",
    ...(editBase?.publicationAttention === undefined
      ? {}
      : { publicationAttention: editBase.publicationAttention }),
    onPendingChange: handlePendingChange,
    onSaveFailure: handleSaveFailure,
    onSaveConfirmed: handleSaveConfirmed,
    onSaveResolutionApplied: handleSaveResolutionApplied,
    onSaveRefusalRestored: handleSaveRefusalRestored,
    readableRevision,
    readMissing: queriedFile.failureReason === "not_found",
    saveResolution,
  });
  const publicationAttention = markdownLease
    ? (markdownSnapshot?.publicationAttention ?? null)
    : genericSaveCoordinator.publicationAttention;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the breadcrumb DOM so the deepest and current crumbs are in view after commit and when it narrows
  useEffect(() => {
    const breadcrumbs = breadcrumbRef.current;
    if (!breadcrumbs) return;
    const current = () =>
      breadcrumbs.querySelector<HTMLElement>("[data-current-file-crumb='true']");
    const crumbs = breadcrumbs.querySelectorAll<HTMLElement>("[data-file-crumb]");
    // Show the deepest crumb when it fits, but never at the cost of the current one.
    crumbs[crumbs.length - 1]?.scrollIntoView({ block: "nearest", inline: "end" });
    current()?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Toolbar actions that appear once the file loads narrow the breadcrumbs; only a shrink
    // that clips a current crumb the user could see scrolls, so widening keeps their place.
    let width = breadcrumbs.getBoundingClientRect().width;
    return observeResize(breadcrumbs, () => {
      const bounds = breadcrumbs.getBoundingClientRect();
      const element = current();
      const crumb = element?.getBoundingClientRect();
      if (crumb && bounds.width < width) {
        // SCIENT-FORK:START — measured from the strip's start edge, which stays put as the strip
        // narrows: the right one right to left.
        const rtl = breadcrumbs.matches(":dir(rtl)");
        const crumbStart = rtl ? bounds.right - crumb.right : crumb.left - bounds.left;
        const crumbEnd = rtl ? bounds.right - crumb.left : crumb.right - bounds.left;
        if (crumbStart >= -1 && crumbEnd <= width + 1 && crumbEnd > bounds.width + 1) {
          // SCIENT-FORK:END
          element?.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }
      width = bounds.width;
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new path or trail re-renders the crumbs, and read access mounts them, so the current one scrolls back into view.
  }, [breadcrumbPath, breadcrumbTrail, canReadFiles]);

  // SCIENT-FORK:START — the file list's switch is the tab strip's Files button
  // SCIENT-FORK:END

  const handleOpenInBrowser = () => {
    if (
      !canReadFiles ||
      !canOperatePreview ||
      !absolutePath ||
      !relativePath ||
      !environmentHttpBaseUrl
    )
      return;
    void (async () => {
      const result = await openFileInPreview({
        threadRef,
        workspaceRoot: cwd,
        filePath: absolutePath,
        httpBaseUrl: environmentHttpBaseUrl,
        createAssetUrl,
        openPreview,
      });
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
        return;
      }
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Unable to open file in browser`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    })();
  };

  // The coordinator keeps its create-only guard until a replacement is accepted.
  // Once the file returns, offer the choices for that copy instead of both notices.
  const showMissingDraft =
    !markdownLease &&
    genericSaveCoordinator.currentMissing &&
    (file.failureReason === "not_found" || (file.error === null && reloadNotice === null));
  const freshnessNoticeProps = {
    relativePath,
    notice: reloadNotice,
    getDraftSource: genericSaveCoordinator.getDraftSource,
    onRetryRead: retryRead,
    readError: isFolder || showMissingDraft ? null : file.error,
    readFailureReason: file.failureReason,
    missingFileChoices: missingFile.paths,
    onOpenFile,
    saveError,
    saveRetryReady,
    hasFallbackData: file.data !== null,
    reloading: file.isPending,
    onCancel: cancelReloadNotice,
    onReload: requestManualReload,
    onRequestOverwrite: requestOverwrite,
    onRetrySave: requestRetrySave,
    onResolve: resolveReloadNotice,
  };
  if (attachment === undefined && !canReadFiles) {
    if (fileAccess.isPending) {
      if (relativePath && isLatexPreviewFile(relativePath)) return <LatexDocumentPreparation />;
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          <T>Checking file access...</T>
        </div>
      );
    }
    return (
      <div className="p-4 text-sm text-muted-foreground">
        {fileAccess.error ?? gt`This connection cannot read host files.`}
      </div>
    );
  }

  const showsHeader = breadcrumbPath !== null && breadcrumbTrail !== null;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {showsHeader ? (
        <div
          className={cn(
            FILE_SURFACE_SUBHEADER_CLASS,
            pairsMarkdownViews && renderMarkdown && "in-data-[preview-panel-mode=inline]:mb-2",
          )}
          data-surface-subheader
        >
          {/* SCIENT-FORK:START — -me-1 gives back the room the crumbs' ps-1 takes, so the path stays put */}
          <PreviewTabHistoryButtons
            className="-me-1"
            threadRef={threadRef}
            surfaceId={scientSurfaceId}
            keybindings={keybindings}
          />
          {/* SCIENT-FORK:END */}
          <ScrollArea
            radius="none"
            ref={breadcrumbRef}
            hideScrollbars
            scrollFade
            // SCIENT-FORK: the current crumb's width is capped by the strip's (`cqw`).
            className="@container min-w-0 flex-1"
            data-file-breadcrumbs
          >
            {/* SCIENT-FORK:START — a workspace file's crumbs browse with Scient's picker and carry the rename control; host paths and folders walked up by crumbs keep upstream's navigating crumbs */}
            {scientCrumbPath === null ? (
              <div className="flex h-full w-max min-w-full items-center scient-reading-ui text-xs">
                <FileBreadcrumbs
                  cwd={cwd}
                  environmentId={environmentId}
                  onNavigateFolder={navigateToFolder}
                  onOpenFile={onOpenFile}
                  projectName={projectName}
                  relativePath={breadcrumbPath}
                  trail={breadcrumbTrail}
                  workspaceMutationId={workspaceMutationId}
                />
              </div>
            ) : (
              <FileBreadcrumbNavigator
                environmentId={environmentId}
                cwd={cwd}
                projectName={projectName}
                relativePath={scientCrumbPath}
                onOpenFile={onOpenFile}
                currentFileControl={
                  canRenameFile ? (
                    <FileRenameButton
                      beforeRename={
                        markdownLease ? () => markdownLease.holdForRename() : holdPanelFileForRename
                      }
                      onMutationFailure={(cause, mutationId) =>
                        markdownLease
                          ? markdownLease.noteMutationFailure(cause, mutationId)
                          : genericSaveCoordinator.noteMutationFailure(cause, mutationId)
                      }
                      resolveAttention={(recoveryId, currentRevision) =>
                        markdownLease
                          ? markdownLease.resolveRetainedAttention(recoveryId, currentRevision)
                          : genericSaveCoordinator.resolveRetainedAttention(
                              recoveryId,
                              currentRevision,
                            )
                      }
                      acknowledgeRefusal={(currentRevision) =>
                        markdownLease
                          ? Promise.resolve(false)
                          : genericSaveCoordinator.reviewUnchangedRefusal(currentRevision)
                      }
                      {...(isRichMarkdown
                        ? {
                            normalize: normalizeMarkdownCreatePath,
                            invalidMessage: gt`Enter a relative Markdown path inside this workspace.`,
                          }
                        : {})}
                      {...(latexRename?.includedBy
                        ? {
                            notice: (
                              <T>
                                <Var>{latexRename.includedBy}</Var> includes this file. After
                                renaming, update the line that includes it.
                              </T>
                            ),
                          }
                        : {})}
                      {...(markdownLease && moveInPlace
                        ? { moveInPlace, pendingRename: markdownLease.getRenameIntent() }
                        : {
                            renameJournal: {
                              pendingRename: genericSaveCoordinator.getRenameIntent(),
                              isCurrent: genericSaveCoordinator.isRenameCurrent,
                              beginRename: (to: string) =>
                                genericSaveCoordinator.beginRename(
                                  { environmentId, cwd, relativePath },
                                  { environmentId, cwd, relativePath: to },
                                ),
                              acknowledgeRename: genericSaveCoordinator.acknowledgeRename,
                              rejectRename: genericSaveCoordinator.rejectRename,
                            },
                          })}
                      environmentId={environmentId}
                      cwd={cwd}
                      relativePath={scientCrumbPath}
                      revision={renameRevision}
                      metadataOnly={
                        !markdownLease &&
                        (file.failure === "binary_file" || file.data?.truncated === true)
                      }
                      disabled={renameDisabled}
                      label={scientCrumbPath.slice(scientCrumbPath.lastIndexOf("/") + 1)}
                      onOpenFile={onOpenFile}
                      onRenamed={(destinationRelativePath) =>
                        applyScientFileRename({
                          environmentId,
                          cwd,
                          relativePath: scientCrumbPath,
                          usesDocumentSession,
                          destinationRelativePath,
                          onFileRenamed,
                        })
                      }
                    />
                  ) : undefined
                }
              />
            )}
            {/* SCIENT-FORK:END */}
          </ScrollArea>
          {absolutePath &&
          (environmentId === primaryEnvironmentId ||
            environmentId === hostEnvironmentId ||
            remoteOpenState.mode !== "local-exec") ? (
            <OpenInPicker
              environmentId={environmentId}
              openFavoriteEditorShortcutLabel={shortcutLabelForCommand(
                keybindings,
                "editor.openFavorite",
              )}
              availableEditors={availableEditors}
              enableShortcut={openInShortcutEnabled}
              openInCwd={absolutePath}
              openInCwdIsFile={file.isFile}
              compact
              fileManagerAction={fileManagerAction}
              // SCIENT-FORK: usage reports count this only right after a problem with an Office file.
              onOpened={() => {
                if (relativePath !== null)
                  officeLeftFor(environmentId, cwd, relativePath, "other-program");
              }}
            />
          ) : null}
          {/* Word wrap comes before the view toggle, so the toggle keeps its place
              when it switches to the source and back. */}
          {showsRawText ? (
            <FileSurfaceAction
              label={wordWrap ? gt`Disable word wrap` : gt`Enable word wrap`}
              pressed={wordWrap}
              onPress={() => setWordWrapOverride(!wordWrap)}
            >
              <WrapTextIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : canToggleRenderedForSurface ? (
            // The rich view has no word wrap; its place stays, so Open in and
            // the buttons after it do not move when the view changes.
            <span aria-hidden="true" className="h-8 w-8 shrink-0 sm:h-7 sm:w-7" />
          ) : null}
          {isPodcastDocument && relativePath ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                runAfterPendingSave([relativePath], () => {
                  setPodcastView({ path: relativePath, podcast: !showPodcast });
                })
              }
            >
              {showPodcast ? (
                <T>Markdown</T>
              ) : (
                <>
                  <PodcastIcon />
                  <T>Podcast</T>
                </>
              )}
            </Button>
          ) : null}
          {/* SCIENT-FORK:START — Edit or Read, from the Office view that is open. */}
          <div ref={setOfficeModeSlot} className="contents" />
          {/* SCIENT-FORK:END */}
          {canToggleRenderedForSurface && !showPodcast ? (
            // SCIENT-FORK: a paired Source view lets presses here keep its caret for the switch.
            <span ref={markdownViewToggleRef} className="contents">
              <FileSurfaceAction
                label={
                  pendingMarkdownView === null
                    ? renderedToggleLabel(renderedMode!, surfaceRendered, m)
                    : pendingMarkdownView === "source"
                      ? m(msg("Stop opening markdown source"))
                      : m(msg("Stop opening rendered markdown"))
                }
                pressed={surfaceRendered}
                onPress={() =>
                  pendingMarkdownView !== null && markdownViewSwitch !== null
                    ? markdownViewSwitch.cancel()
                    : handleRenderedChange(!surfaceRendered)
                }
              >
                {surfaceRendered ? (
                  <Code2Icon className="size-3.5" />
                ) : renderedMode === "table" ? (
                  <Table2Icon className="size-3.5" />
                ) : (
                  <EyeIcon className="size-3.5" />
                )}
              </FileSurfaceAction>
            </span>
          ) : null}
          {copyableContents !== null && previewPath !== null ? (
            <FileSurfaceAction
              label={isCopied ? gt`Copied` : gt`Copy contents`}
              onPress={() => copyToClipboard(copyableContents, previewPath)}
            >
              {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
            </FileSurfaceAction>
          ) : null}
          {/* SCIENT-FORK: the data grid shows this file, so no large-text viewer holds its copy. */}
          {showsLargeText && !showDataGrid && absolutePath && relativePath ? (
            <LargeFileActions name={relativePath} copyContents={copyLargeText} />
          ) : null}
          {canOpenInBrowser ? (
            <FileSurfaceAction
              label={gt`Open file in preview browser`}
              onPress={handleOpenInBrowser}
            >
              <Globe className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {!isHostFile && !isFolder && relativePath && attachment === undefined ? (
            <ScientFileVersionHistory
              texLease={
                isLatexPreviewFile(relativePath) && !latexProtection && canWriteFiles
                  ? (markdownLease ?? undefined)
                  : undefined
              }
              key={documentSurfaceKey}
              environmentId={environmentId}
              cwd={cwd}
              relativePath={relativePath}
              canWrite={canWriteFiles}
              canAcceptCurrent={
                markdownLease
                  ? markdownLease.getPendingInput() === null && !markdownSnapshot?.editingBlocked
                  : true
              }
              onOpenFile={onOpenFile}
              {...(publicationAttention == null ? {} : { publicationAttention })}
              reviewRequired={!markdownLease && genericSaveCoordinator.reviewRequired}
              onReviewCurrent={genericSaveCoordinator.reviewUnchangedRefusal}
              {...(markdownLease || genericSaveEnabled
                ? {
                    onAcceptCurrent: (recoveryId: string, currentRevision: string | null) =>
                      markdownLease
                        ? markdownLease.resolveRetainedAttention(recoveryId, currentRevision)
                        : genericSaveCoordinator.resolveRetainedAttention(
                            recoveryId,
                            currentRevision,
                          ),
                  }
                : {})}
            />
          ) : null}
          {/* SCIENT-FORK:START — the Overleaf chip of a file in a linked folder, beside "Saved" */}
          {relativePath && !isHostFile && !isFolder ? (
            <PreviewOverleafFileChip
              environmentId={environmentId}
              cwd={cwd}
              relativePath={relativePath}
              threadRef={threadRef}
            />
          ) : null}
          {/* SCIENT-FORK:END */}
          {/* SCIENT-FORK:START — an audio or video file's Transcribe, or its transcript */}
          {(isAudio || isVideo) && absolutePath && !isHostFile && attachment === undefined ? (
            <TranscribeFileAction
              environmentId={environmentId}
              cwd={cwd}
              absolutePath={absolutePath}
              threadRef={threadRef}
            />
          ) : null}
          {/* SCIENT-FORK:END */}
          {relativePath && isLatexPreviewFile(relativePath) ? (
            <ScientFileFreshnessStatus
              {...freshnessNoticeProps}
              draftStatus={
                latexProtection?.key === `${environmentId}\0${cwd}\0${relativePath}`
                  ? latexProtection
                  : showsLargeText
                    ? {
                        label: gt`Read-only`,
                        detail: gt`Large LaTeX file. Read-only source. Editing and compilation are unavailable.`,
                      }
                    : null
              }
              pending={effectiveSourcePending}
              retrying={markdownSnapshot?.retrying ?? false}
              sessionAttention={
                markdownSnapshot?.attention ??
                (markdownSnapshot?.conflict
                  ? "conflict"
                  : markdownSnapshot?.error
                    ? markdownSnapshot.pending
                      ? "failure"
                      : "refresh"
                    : null)
              }
            />
          ) : null}
          {saveSelection ? (
            <FileSurfaceAction
              label={gt`${plural({ count }, { one: part`Save ${{ count }} file`, other: part`Save ${{ count }} files` })}`}
              disabled={savingFiles === selectedFiles}
              focusableWhenDisabled
              onPress={() => {
                setSavingFiles(selectedFiles);
                void saveSelection().finally(() =>
                  setSavingFiles((files) => (files === selectedFiles ? null : files)),
                );
              }}
            >
              <Download className="size-3.5" />
            </FileSurfaceAction>
          ) : canSaveCopy && !isHostFile && isRichMarkdown && markdownLease && relativePath ? (
            // A Markdown file downloads as itself, or as a PDF or Word document.
            <MarkdownDownloadMenu
              environmentId={environmentId}
              cwd={cwd}
              relativePath={relativePath}
              threadRef={threadRef}
              persistence={markdownLease}
              onSaveCopy={handleSaveCopy}
            />
          ) : canSaveCopy && latexDownloads ? (
            <DocumentDownloadMenu
              {...latexDownloads}
              sourceLabel={gt`LaTeX source (.tex)`}
              onSaveCopy={handleSaveCopy}
            />
          ) : canSaveCopy ? (
            <FileSurfaceAction label={gt`Save a copy to this device`} onPress={handleSaveCopy}>
              <Download className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {/* Document previews render their actions here instead of a second header row. */}
          <div ref={setDocumentActionsSlot} className="contents" />
          {attachment === undefined && previewPath !== null ? (
            <ScientFileReloadButton
              automaticRefreshUnavailable={automaticRefreshUnavailable || sessionWatch.unavailable}
              isPending={markdownSnapshot?.reading ?? file.isPending}
              onReload={
                markdownLease
                  ? () => {
                      sessionWatch.refresh();
                      void markdownLease.refresh();
                    }
                  : admissionError
                    ? retryAdmission
                    : requestManualReload
              }
            />
          ) : null}
          {/* SCIENT-FORK:START — the tab strip's Files button shows and hides the list */}
          {/* SCIENT-FORK:END */}
        </div>
      ) : null}
      {markdownLease ? (
        <ScientMarkdownPersistenceNotice
          key={documentSurfaceKey}
          persistence={markdownLease}
          returnToSource={() =>
            latexReviewCaret.current?.() ??
            (showsRenderedMarkdown
              ? (renderedReviewCaret.current?.() ?? false)
              : focusSourceCaret(fileEditorRef.current))
          }
          onOpenFile={onOpenFile}
          {...(!showsRenderedMarkdown
            ? {
                onReturnToRich: () =>
                  pairsMarkdownViews && markdownViewSwitch !== null
                    ? markdownViewSwitch.request("rendered")
                    : applyMarkdownViewChange(true),
              }
            : {})}
          {...(markdownRefreshCopy ? { refreshCopy: markdownRefreshCopy } : {})}
          {...(markdownRefreshFailure?.reason === "not_found"
            ? { missingFileChoices: missingFile.paths }
            : {})}
        />
      ) : showMissingDraft && !saveError?.attention ? (
        <MissingFileNotice
          disabled={!canWriteFiles || file.data === null}
          onRecreate={() => genericSaveCoordinator.recreateMissingCurrent(file.data!.contents)}
        />
      ) : !isHostFile && relativePath && isLatexPreviewFile(relativePath) ? null : (
        <ScientFileFreshnessNotices {...freshnessNoticeProps} />
      )}
      {relativePath && !attachment && !isHostFile && !canWriteFiles && !fileAccess.isPending ? (
        <div className="shrink-0 border-b px-3 py-1.5 text-2xs text-muted-foreground">
          <T>Read-only connection. Unsaved edits are kept until write access returns.</T>
        </div>
      ) : null}
      {relativePath && !markdownLease && !isPdf && file.data?.readOnly ? (
        <div className="shrink-0 border-b border-border/50 bg-muted/35 px-3 py-1.5 scient-reading-micro text-muted-foreground">
          {/* SCIENT-FORK: the read-only notice in the active language. */}
          {readOnlyNotice(m)}
        </div>
      ) : null}
      {/* SCIENT-FORK:START — only the source text preview uses the byte-limit notice. */}
      {previewPath &&
      attachment === undefined &&
      !markdownLease &&
      !isMedia &&
      !renderBrowserFile &&
      file.data?.truncated &&
      !showsLargeText &&
      !showDataGrid ? (
        <div className="shrink-0 border-b border-warning/20 bg-warning-surface px-3 py-1.5 scient-reading-micro text-warning-foreground">
          {gt`${plural({ count: file.data.byteLength }, { one: part`Read-only preview limited to the first 1 MB of a ${{ formatted: sizeFormat.format(file.data.byteLength) }} byte file.`, other: part`Read-only preview limited to the first 1 MB of a ${{ formatted: sizeFormat.format(file.data.byteLength) }} byte file.` })}`}
        </div>
      ) : null}
      {/* SCIENT-FORK:END */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* SCIENT-FORK: the shelf keeps the views of documents left recently. */}
        <ScientDocumentShelf
          header={officeModeSlot} // SCIENT-FORK: the file that shows puts its Edit or Read button there.
          scope={JSON.stringify([threadRef.threadId, canWriteFiles, hostsWord])} // SCIENT-FORK: release hidden editors on access loss.
          className={cn("min-w-0 flex-1 flex-col overflow-hidden", previewPath ? "flex" : "hidden")}
          // While a file this panel saves is being renamed, it takes no edits:
          // a save started now would go to the name that is going away.
          inert={renamingInPlace || undefined}
        >
          {isFolder ? null : relativePath && attachment ? (
            <AttachmentFilePreview
              key={`${environmentId}:${attachment.id}`}
              name={attachment.name}
              mimeType={attachment.mimeType}
              sizeBytes={attachment.sizeBytes}
              asset={{ environmentId, attachmentId: attachment.id }}
              htmlRender={attachment.htmlRender === true}
              onAttachFile={onAttachFile}
              threadRef={threadRef}
            />
          ) : // SCIENT-FORK:START — the read failure says why nothing can be shown
          relativePath && blockingReadFailure ? (
            blockingReadFailure // SCIENT-FORK:END
          ) : relativePath && isVideo && absolutePath ? (
            <WorkspaceVideoPreview
              key={`${environmentId}:${threadRef.threadId}:${absolutePath}`}
              environmentId={environmentId}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              name={relativePath}
              workspaceMutationId={workspaceMutationId}
              refreshRevision={fileRefreshRevision}
              refreshKey={viewerRefreshKey}
            />
          ) : relativePath && isAudio && absolutePath ? (
            <WorkspaceAudioPreview
              key={`${environmentId}:${threadRef.threadId}:${absolutePath}`}
              environmentId={environmentId}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              name={relativePath}
              workspaceMutationId={workspaceMutationId}
              refreshRevision={fileRefreshRevision}
              refreshKey={viewerRefreshKey}
            />
          ) : relativePath && isImage && absolutePath ? (
            <WorkspaceImagePreview
              key={absolutePath}
              environmentId={environmentId}
              threadRef={threadRef}
              draft={draft}
              workspaceRoot={cwd}
              relativePath={relativePath}
              absolutePath={absolutePath}
              alt={relativePath}
              // SCIENT-FORK:START
              refreshKey={retainedViewerRefreshKey}
              // SCIENT-FORK:END
            />
          ) : relativePath && isPdf && absolutePath && pdfSource ? (
            // SCIENT-FORK: kept hidden for a while once left.
            <ShelfItem shelfKey={documentShelfKey}>
              <ScientSurfaceSuspense>
                <ScientPdfReader
                  key={absolutePath}
                  source={pdfSource}
                  readerScope={threadRef.threadId}
                  // SCIENT-FORK:START
                  refreshKey={retainedViewerRefreshKey}
                  // SCIENT-FORK:END
                  // SCIENT-FORK:START — Ask in chat quotes this PDF into the panel's conversation.
                  citeThread={threadRef}
                  // SCIENT-FORK:END
                />
              </ScientSurfaceSuspense>
            </ShelfItem>
          ) : relativePath && renderBrowserFile && !isPdf && absolutePath ? (
            <WorkspaceBrowserPreview
              key={absolutePath}
              environmentId={environmentId}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              relativePath={relativePath}
              title={relativePath}
              workspaceMutationId={workspaceMutationId}
              refreshKey={viewerRefreshKey}
              manualReloadKey={manualReloadKey}
              refreshRevision={fileRefreshRevision}
            />
          ) : awaitingMarkdownLease && admissionError ? (
            // SCIENT-FORK:START — document session could not be admitted
            <ScientDocumentSessionAdmissionFailure
              admissionError={admissionError}
              onRetry={retryAdmission}
              cwd={cwd}
              relativePath={relativePath}
              contents={file.data?.contents}
              resolvedTheme={resolvedTheme}
              wordWrap={wordWrap}
              onPostRender={fileLineReveal("virtualizer")}
            />
          ) : // SCIENT-FORK:END
          awaitingMarkdownLease ? (
            relativePath && isLatexPreviewFile(relativePath) ? (
              <LatexDocumentPreparation />
            ) : (
              withContentFocus(
                <div
                  className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground"
                  aria-label={gt`Opening editor`}
                />,
                loadingMayOpenEditor,
              )
            )
          ) : // SCIENT-FORK:START — a project workbook opens to be edited, unless this window chose to read
          (wantsSheetEditor || (hostsSheet && openSheets.has(documentShelfKey))) &&
            relativePath &&
            absolutePath ? (
            <ShelfItem shelfKey={`sheet:${documentShelfKey}`}>
              <ScientSurfaceSuspense>
                <OfficeFileContext value={{ citeThread: threadRef, cwd, path: relativePath }}>
                  <ScientSheetSurface
                    key={documentShelfKey}
                    environmentId={environmentId}
                    cwd={cwd}
                    relativePath={relativePath}
                    resource={workspaceViewerAssetResource(
                      { draft, threadRef, workspaceRoot: cwd, absolutePath, relativePath },
                      "media-file",
                    )}
                    refreshToken={`${workspaceMutationId}:${viewerRefreshKey}`}
                    reloadKey={`${documentReloads}`}
                    onOpen={(open) => onSheetOpen(documentShelfKey, open)}
                    retire={wordHost !== undefined && !wantsSheetEditor}
                    onLeave={(chosen) => {
                      if (chosen) setReadsSheets(true);
                      onSheetOpen(documentShelfKey, false);
                    }}
                  />
                </OfficeFileContext>
              </ScientSurfaceSuspense>
            </ShelfItem>
          ) : // SCIENT-FORK:END
          // SCIENT-FORK:START — data files open in the paged grid; CSV and TSV keep their text view
          showDataGrid ? (
            <ScientSurfaceSuspense>
              {offersSheetEditor ? (
                <ShelfHeaderContext value={officeModeSlot}>
                  <EditSheetButton
                    key={documentShelfKey}
                    environmentId={environmentId}
                    cwd={cwd}
                    relativePath={relativePath}
                    onEdit={() => setReadsSheets(false)}
                  />
                </ShelfHeaderContext>
              ) : null}
              <ScientDataFileTable
                key={`${environmentId}:${absolutePath}`}
                environmentId={environmentId}
                absolutePath={absolutePath}
                name={relativePath.split(/[\\/]/).at(-1) || relativePath}
                threadId={threadRef.threadId}
                workspace={
                  isHostFile ? undefined : { cwd, path: relativePath, onOpenPath: onOpenFile }
                }
                viewSql={savedView !== null ? file.data?.contents : undefined}
                onShowSql={savedView === null ? undefined : () => handleRenderedChange(false)}
                refreshToken={`${workspaceMutationId}:${viewerRefreshKey}`}
                reloadKey={`${manualReloadKey}:${fileRefreshRevision}`}
              />
            </ScientSurfaceSuspense>
          ) : // SCIENT-FORK:END
          // SCIENT-FORK:START — an open Word file lives on the server, shared by people and agents
          isProjectWord ? (
            <ShelfItem shelfKey={`word:${documentShelfKey}`}>
              <ScientSurfaceSuspense>
                <OfficeFileContext value={{ citeThread: threadRef, cwd, path: relativePath! }}>
                  <ScientWordSurface
                    key={`${environmentId}:${threadRef.threadId}:${cwd}:${relativePath}`}
                    environmentId={environmentId}
                    cwd={cwd}
                    relativePath={relativePath!}
                    onPendingChange={handleWordPendingChange}
                    onRead={() => leaveWordEditor(wordKey!, true)}
                  />
                </OfficeFileContext>
              </ScientSurfaceSuspense>
            </ShelfItem>
          ) : // SCIENT-FORK:END
          // SCIENT-FORK:START — notebooks live on the server, cell by cell, and never load as text
          isProjectNotebook ? (
            <ScientSurfaceSuspense>
              <ScientNotebookSurface
                key={`${environmentId}:${cwd}:${relativePath}`}
                environmentId={environmentId}
                cwd={cwd}
                relativePath={relativePath!}
                threadRef={threadRef}
                fileRevision={`${workspaceMutationId}:${viewerRefreshKey}:${fileRefreshRevision}`}
              />
            </ScientSurfaceSuspense>
          ) : // SCIENT-FORK:END
          relativePath && absolutePath && showsLargeText ? (
            <WorkspaceLargeTextPreview
              key={`${threadRef.threadId}:${absolutePath}:${renderTable}:${renderMarkdown}:${fileRefreshRevision}`}
              environmentId={environmentId}
              threadRef={threadRef}
              absolutePath={absolutePath}
              draftCwd={draft ? cwd : null}
              name={relativePath}
              delimiter={renderTable ? tableDelimiter : null}
              markdownCwd={renderMarkdown ? cwd : null}
              copyContents={copyLargeText}
              preview={file.data?.contents ?? ""}
              sizeBytes={file.data?.byteLength ?? 0}
              onPostRender={(complete) => fileLineReveal("codeView", complete)}
              workspaceMutationId={workspaceMutationId}
              refreshKey={viewerRefreshKey}
              refreshRevision={fileRefreshRevision}
              revealLine={currentRevealLine}
              revealRequestId={revealRequestId}
              wordWrap={wordWrap}
              onQuoteSelection={(selection) => quoteReadOnlySelection(relativePath, selection)}
            />
          ) : relativePath && absolutePath && documentAsset && (isDocument || previewBinary) ? (
            // SCIENT-FORK: an Office reader quotes this file into the panel's conversation, and is
            // kept hidden for a while once left.
            <ShelfItem shelfKey={documentShelfKey}>
              <OfficeFileContext value={{ citeThread: threadRef, cwd, path: relativePath }}>
                {/* SCIENT-FORK: the way back to the Word editor. */}
                {offersWordEditor ? (
                  <OfficeModeButton to="edit" onPress={() => setReadsWord(false)} />
                ) : null}
                {/* SCIENT-FORK: a possible change remounts the preview only when the file changed;
                  a reload the reader asks for always does, so a failed preview can retry. */}
                <ScientFileRevisionBoundary
                  // SCIENT-FORK: a reader come back to from the Word editor starts from the file as it is now.
                  key={`${documentShelfKey}:${documentReloads}:${wordVisit?.left ?? 0}`}
                  environmentId={environmentId}
                  resource={documentAsset.resource}
                  refreshToken={`${workspaceMutationId}:${viewerRefreshKey}:${wordVisit?.left ?? 0}`}
                >
                  <AttachmentFilePreview
                    name={relativePath.split(/[\\/]/).at(-1) || relativePath}
                    mimeType="application/octet-stream"
                    sizeBytes={0}
                    asset={documentAsset}
                    origin={gt({ context: "label for a file opened from the workspace" })`File`}
                    // The panel's toggle already chose source over its own browser preview.
                    sourceOnly={panelChoosesDocumentView}
                    actionsTarget={showsHeader ? documentActionsSlot : undefined}
                    onSaveCopy={canSaveCopy ? handleSaveCopy : undefined}
                  />
                </ScientFileRevisionBoundary>
                {/* SCIENT-FORK: the end of the Office file context. */}
              </OfficeFileContext>
            </ShelfItem>
          ) : relativePath && file.error && file.data === null ? (
            readFailure
          ) : relativePath && file.data === null ? (
            isLatexPreviewFile(relativePath) ? (
              <LatexDocumentPreparation />
            ) : (
              withContentFocus(
                <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
                  <Spinner size="lg" />
                </div>,
                loadingMayOpenEditor,
              )
            )
          ) : relativePath && file.data ? (
            showPodcast ? (
              <Suspense fallback={<FileSurfaceLoading />}>
                <PodcastFileView
                  key={relativePath}
                  path={relativePath}
                  contents={file.data.contents}
                  {...{ cwd, environmentId, projectId, threadRef, onOpenFile }}
                />
              </Suspense>
            ) : renderMermaid ? (
              <Suspense fallback={<FileSurfaceLoading />}>
                <MermaidFilePreview text={file.data.contents} />
              </Suspense>
            ) : file.data.readOnly || !canWriteFiles || (isHostFile && !externalEditor) ? (
              tableDelimiter && renderTable ? (
                <LargeTextPreview
                  key={relativePath}
                  name={relativePath}
                  text={file.data.contents}
                  delimiter={tableDelimiter}
                  truncated={file.data.truncated}
                />
              ) : isRichMarkdown &&
                renderMarkdown &&
                !file.data.truncated &&
                onCiteFile &&
                !attachment ? (
                <ScientSurfaceSuspense>
                  <ScientMarkdownFileSurface
                    key={JSON.stringify([documentSurfaceKey, file.data.revision, resolvedTheme])}
                    environmentId={environmentId}
                    cwd={cwd}
                    relativePath={relativePath}
                    threadRef={threadRef}
                    persistence={null}
                    readOnlyFile={file.data}
                    onCite={onCiteFile}
                    citationReveal={citationRevealActive ? fileCitation : undefined}
                    citationRevealId={revealRequestId}
                    resolvedTheme={resolvedTheme}
                    onOpenFile={onOpenFile}
                  />
                </ScientSurfaceSuspense>
              ) : isMarkdownDocument && renderMarkdown ? (
                <RenderedMarkdownSurface
                  key={relativePath}
                  environmentId={environmentId}
                  cwd={cwd}
                  relativePath={relativePath}
                  threadRef={threadRef}
                  contents={file.data.contents}
                  initialSource={queriedFile.authoritativeData?.contents ?? ""}
                  revision={queriedFile.authoritativeData?.revision ?? ""}
                  {...(queriedFile.authoritativeData?.publicationAttention === undefined
                    ? {}
                    : { publicationAttention: queriedFile.authoritativeData.publicationAttention })}
                  truncated={file.data.truncated}
                  workspaceMutationId={withRefreshRevision(
                    workspaceMutationId,
                    fileRefreshRevision,
                  )}
                  readOnly
                  onPendingChange={handlePendingChange}
                  onSaveFailure={handleSaveFailure}
                  onSaveConfirmed={handleSaveConfirmed}
                  onSaveResolutionApplied={handleSaveResolutionApplied}
                  saveResolution={saveResolution}
                />
              ) : (
                // SCIENT-FORK:START
                <StaticTextFileSurface
                  key={`${threadRef.threadId}:${relativePath}:${resolvedTheme}:${file.data.revision}`}
                  threadRef={threadRef}
                  onCite={onCiteFile}
                  citationReveal={citationRevealActive ? fileCitation : undefined}
                  revealRequestId={revealRequestId}
                  cwd={cwd}
                  relativePath={relativePath}
                  contents={file.data.contents}
                  resolvedTheme={resolvedTheme}
                  wordWrap={wordWrap}
                  onPostRender={fileLineReveal("virtualizer")}
                />
                // SCIENT-FORK:END
              )
            ) : !isHostFile && isLatexPreviewFile(relativePath) ? (
              <ScientSurfaceSuspense fallback={<LatexDocumentPreparation />}>
                <ScientLatexSurface
                  // Theme is a presentation prop. Remounting here destroys the
                  // live caret, in-document navigation and pagination in flight.
                  key={documentSurfaceKey}
                  focusReviewCaret={latexReviewCaret}
                  onDownloadActions={setLatexDownloads}
                  onRenameContext={setLatexRename}
                  onFileProtection={setLatexProtection}
                  startBar={newDocument.startBar}
                  templateActions={newDocument.templateActions}
                  environmentId={environmentId}
                  cwd={cwd}
                  relativePath={relativePath}
                  latexRootRelativePath={latexRootRelativePath}
                  composerDraftTarget={composerDraftTarget}
                  contents={file.data.contents}
                  revision={file.data.revision}
                  truncated={file.data.truncated}
                  // Without a session the file is read-only or too large to edit completely.
                  persistence={markdownLease}
                  resolvedTheme={resolvedTheme}
                  revealLine={currentRevealLine}
                  revealRequestId={revealRequestId}
                  latexPresentationRequest={latexPresentationRequest}
                  threadRef={threadRef}
                  onCite={onCiteFile}
                  citationReveal={citationRevealActive ? fileCitation : undefined}
                  wordWrap={wordWrap}
                  onPostRender={fileLineReveal("virtualizer")}
                  onOpenFileSource={onOpenFileSource}
                  onLatexPresentationRequestHandled={onLatexPresentationRequestHandled}
                />
              </ScientSurfaceSuspense>
            ) : !isHostFile && computeSourceLanguage !== null && !file.data.truncated ? (
              withContentFocus(
                <ScientSurfaceSuspense>
                  <ScientComputeFileSurface
                    onEditorChange={handleEditorChangeStable}
                    onCite={onCiteFile}
                    citationReveal={citationRevealActive ? fileCitation : undefined}
                    citationBaseline={file.authoritativeData?.contents}
                    key={computeContextId}
                    language={computeSourceLanguage}
                    environmentId={environmentId}
                    threadRef={threadRef}
                    contextId={computeContextId!}
                    cwd={cwd}
                    relativePath={relativePath}
                    composerDraftTarget={composerDraftTarget}
                    contents={file.data.contents}
                    initialSource={queriedFile.authoritativeData?.contents ?? ""}
                    revision={queriedFile.authoritativeData?.revision ?? ""}
                    resolvedTheme={resolvedTheme}
                    revealRequestId={revealRequestId}
                    wordWrap={wordWrap}
                    sourcePending={
                      effectiveSourcePending ||
                      (file.authoritativeData !== null &&
                        file.data.contents !== file.authoritativeData.contents)
                    }
                    onPostRender={fileLineReveal("virtualizer")}
                    onPendingChange={handlePendingChange}
                    onSaveFailure={handleSaveFailure}
                    onSaveConfirmed={handleSaveConfirmed}
                    onSaveResolutionApplied={handleSaveResolutionApplied}
                    saveResolution={saveResolution}
                  />
                </ScientSurfaceSuspense>,
                computeShowsEditor,
              )
            ) : pairsMarkdownViews && markdownLease ? (
              // SCIENT-FORK:START — both views of the open document, each kept once used.
              <MarkdownPairedViews
                key={documentSurfaceKey}
                persistence={markdownLease}
                requested={renderMarkdown ? "rendered" : "source"}
                revealLine={renderMarkdown ? null : revealLine}
                revealRequestId={revealRequestId}
                onActivated={(kind) => applyMarkdownViewChange(kind === "rendered")}
                onSwitch={setMarkdownViewSwitch}
                focusReviewCaret={renderedReviewCaret}
                rendered={(viewBinding) => (
                  <ScientSurfaceSuspense>
                    {/* A new document's file name, drawn on its page. */}
                    {newDocument.startBar}
                    <ScientMarkdownFileSurface
                      environmentId={environmentId}
                      cwd={cwd}
                      relativePath={relativePath}
                      threadRef={threadRef}
                      persistence={markdownLease}
                      viewBinding={viewBinding}
                      {...(onCiteFile ? { onCite: onCiteFile } : {})}
                      citationReveal={citationRevealActive ? fileCitation : undefined}
                      citationRevealId={revealRequestId}
                      resolvedTheme={resolvedTheme}
                      onOpenFile={onOpenFile}
                      // The same document's source opens at the line without waiting for a save.
                      onOpenFileSource={(path, line) =>
                        path === relativePath
                          ? onOpenFileSource(path, line)
                          : runAfterPendingSave([relativePath], () => onOpenFileSource(path, line))
                      }
                    />
                  </ScientSurfaceSuspense>
                )}
                source={(viewBinding) =>
                  withContentFocus(
                    <MarkdownSourceSurface
                      threadRef={threadRef}
                      onCite={onCiteFile}
                      citationReveal={citationRevealActive ? fileCitation : undefined}
                      persistence={markdownLease}
                      viewBinding={viewBinding}
                      environmentId={environmentId}
                      cwd={cwd}
                      relativePath={relativePath}
                      composerDraftTarget={composerDraftTarget}
                      resolvedTheme={resolvedTheme}
                      revealRequestId={revealRequestId}
                      wordWrap={wordWrap}
                      onPostRender={fileLineReveal("virtualizer")}
                      onEditorChange={handleEditorChangeStable}
                      viewToggleRef={markdownViewToggleRef}
                    />,
                  )
                }
              />
            ) : // SCIENT-FORK:END
            markdownLease ? (
              withContentFocus(
                <MarkdownSourceSurface
                  threadRef={threadRef}
                  onCite={onCiteFile}
                  citationReveal={citationRevealActive ? fileCitation : undefined}
                  key={documentSurfaceKey}
                  persistence={markdownLease}
                  environmentId={environmentId}
                  cwd={cwd}
                  relativePath={relativePath}
                  composerDraftTarget={composerDraftTarget}
                  resolvedTheme={resolvedTheme}
                  revealRequestId={revealRequestId}
                  wordWrap={wordWrap}
                  onPostRender={fileLineReveal("virtualizer")}
                  onEditorChange={handleEditorChangeStable}
                />,
              )
            ) : isMarkdownDocument && renderMarkdown ? (
              <RenderedMarkdownSurface
                key={relativePath}
                environmentId={environmentId}
                cwd={cwd}
                relativePath={relativePath}
                threadRef={threadRef}
                contents={file.data.contents}
                initialSource={queriedFile.authoritativeData?.contents ?? ""}
                revision={queriedFile.authoritativeData?.revision ?? ""}
                truncated={file.data.truncated}
                // A refresh re-mints embedded images too; their cached URLs keep the old bytes.
                workspaceMutationId={withRefreshRevision(workspaceMutationId, fileRefreshRevision)}
                readOnly={file.data.truncated || isHostFile || !canWriteFiles}
                onPendingChange={handlePendingChange}
                onSaveFailure={handleSaveFailure}
                onSaveConfirmed={handleSaveConfirmed}
                onSaveResolutionApplied={handleSaveResolutionApplied}
                saveResolution={saveResolution}
              />
            ) : tableDelimiter && renderTable ? (
              <LargeTextPreview
                key={`${threadRef.threadId}:${relativePath}`}
                name={relativePath}
                text={file.data.contents}
                truncated={file.data.truncated}
                delimiter={tableDelimiter}
              />
            ) : file.data.truncated ? (
              // SCIENT-FORK:START
              <StaticTextFileSurface
                key={`${threadRef.threadId}:${relativePath}:${resolvedTheme}:${file.data.revision}`}
                threadRef={threadRef}
                onCite={onCiteFile}
                citationReveal={citationRevealActive ? fileCitation : undefined}
                revealRequestId={revealRequestId}
                cwd={cwd}
                relativePath={relativePath}
                contents={file.data.contents}
                resolvedTheme={resolvedTheme}
                wordWrap={wordWrap}
                onPostRender={fileLineReveal("virtualizer")}
              />
            ) : // SCIENT-FORK:END
            (isHostFile && !externalEditor) || !canWriteFiles ? (
              <StaticTextFileSurface
                key={previewPositionKey(environmentId, threadRef.threadId, cwd, relativePath)}
                threadRef={threadRef}
                onCite={onCiteFile}
                citationReveal={citationRevealActive ? fileCitation : undefined}
                revealRequestId={revealRequestId}
                cwd={cwd}
                relativePath={relativePath}
                contents={file.data.contents}
                resolvedTheme={resolvedTheme}
                wordWrap={wordWrap}
                onPostRender={fileLineReveal("virtualizer")}
              />
            ) : (
              withContentFocus(
                <EditableFileSurface
                  threadRef={threadRef}
                  onCite={onCiteFile}
                  citationReveal={citationRevealActive ? fileCitation : undefined}
                  citationBaseline={file.authoritativeData?.contents}
                  key={`${threadRef.threadId}:${relativePath}`}
                  environmentId={environmentId}
                  projectId={projectId}
                  cwd={cwd}
                  relativePath={relativePath}
                  composerDraftTarget={composerDraftTarget}
                  contents={file.data.contents}
                  initialSource={editBase?.contents ?? ""}
                  revision={editBase?.revision ?? ""}
                  {...(editBase?.publicationAttention === undefined
                    ? {}
                    : { publicationAttention: editBase.publicationAttention })}
                  resolvedTheme={resolvedTheme}
                  revealRequestId={revealRequestId}
                  wordWrap={wordWrap}
                  onPostRender={fileLineReveal("virtualizer")}
                  onPendingChange={handlePendingChange}
                  onSaveFailure={handleSaveFailure}
                  onSaveConfirmed={handleSaveConfirmed}
                  onSaveResolutionApplied={handleSaveResolutionApplied}
                  saveResolution={saveResolution}
                  onEditorChange={handleEditorChangeStable}
                />,
              )
            )
          ) : null}
        </ScientDocumentShelf>
        {/* SCIENT-FORK:START — Keep the reader's width while parked without running a second file tree. */}
        {showExplorer && shelfParked ? (
          <FileExplorerPane resizable>{null}</FileExplorerPane>
        ) : /* SCIENT-FORK:END */ showExplorer ? (
          <PreviewFileExplorer
            resizable={Boolean(previewPath)}
            environmentId={environmentId}
            cwd={hostFolderPath ?? cwd}
            projectName={hostFolderPath ?? projectName}
            hostFolder={hostFolderPath !== null}
            selectedPath={
              hostFolderPath === null
                ? relativePath
                : trailChildOf(hostFolderPath, breadcrumbTrail ?? hostFolderPath)
            }
            selectedPathRevealId={revealRequestId}
            onOpenFile={onOpenFile}
            onOpenFileSource={onOpenFileSource}
            onOpenFilePreview={openFilePreview}
            onSelectedFilesChange={setSelectedFiles}
            answersPanelFind={!previewPath}
            workspaceMutationId={workspaceMutationId}
            // SCIENT-FORK:START — the Files tab's Back and Forward sit in its toolbar
            {...(previewPath === null
              ? {
                  scientToolbarLeading: (
                    <TabHistoryButtons
                      threadRef={threadRef}
                      surfaceId={scientSurfaceId}
                      keybindings={keybindings}
                    />
                  ),
                }
              : {})}
            // SCIENT-FORK:END
            {...(previewPath ? { onRefreshSelectedFile: refreshSelectedFile } : {})}
          />
        ) : null}
      </div>
    </div>
  );
}

// A draft has no thread yet, so its download is scoped to the draft's workspace instead.
function largeFileResource(
  threadRef: ScopedThreadRef,
  absolutePath: string,
  draftCwd: string | null,
): AssetResource {
  return draftCwd === null
    ? {
        _tag: "media-file",
        threadId: threadRef.threadId,
        path: absolutePath,
        disposition: "attachment",
      }
    : {
        _tag: "draft-workspace-file",
        cwd: draftCwd,
        path: absolutePath,
        disposition: "attachment",
      };
}

// SCIENT-FORK:START — the header's Save a copy saves this file, so only Copy is added here.
/** Copy for a file past the 1 MB preview, which the panel holds only in its viewer. */
function LargeFileActions(props: {
  name: string;
  copyContents: RefObject<(() => Promise<string>) | null>;
}) {
  const m = useMessages();
  const gt = useGT();
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const { copyToClipboard, isCopied: hasCopied } = useCopyToClipboard<string>({
    target: namedClipboardTarget(props.name),
    onCopy: setCopiedPath,
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: gt`Could not copy file`,
        description: thrownErrorMessage(error, m) ?? error.message,
      }),
  });
  const isCopied = hasCopied && copiedPath === props.name;
  const showError = (cause: unknown) => {
    toastManager.add({
      type: "error",
      title: gt`Could not read file`,
      description: thrownErrorMessage(cause, m) ?? gt`Try again.`,
    });
  };
  return (
    <FileSurfaceAction
      label={isCopied ? gt`Copied` : gt`Copy contents`}
      onPress={() => {
        const copy = props.copyContents.current;
        if (!copy) return;
        const name = props.name;
        void copy()
          .then((text) => copyToClipboard(text, name))
          .catch(showError);
      }}
    >
      {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
    </FileSurfaceAction>
  );
}
// SCIENT-FORK:END

export function WorkspaceLargeTextPreview(props: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  absolutePath: string;
  /** The draft's workspace while the thread does not exist yet. */
  draftCwd: string | null;
  name: string;
  delimiter: "," | "\t" | null;
  /** Renders the file as Markdown resolving links against this workspace; null shows source. */
  markdownCwd: string | null;
  copyContents: RefObject<(() => Promise<string>) | null>;
  /** The first megabyte already read, shown until the whole file arrives. */
  preview: string;
  sizeBytes: number;
  onPostRender?: ComponentProps<typeof LargeFilePreview>["onPostRender"];
  workspaceMutationId: string | null;
  refreshKey: number;
  refreshRevision?: number;
  revealLine: number | null;
  revealRequestId: number;
  wordWrap: boolean;
  onQuoteSelection?: (selection: ReadOnlySourceQuoteSelection) => void;
}) {
  const m = useMessages();
  const isLocalFile = useAtomValue(clientHostEnvironmentAtom(props.environmentId));
  const resource = largeFileResource(props.threadRef, props.absolutePath, props.draftCwd);
  const gt = useGT();
  const [revision, setRevision] = useState(0);
  const showError = (cause: unknown) => {
    toastManager.add({
      type: "error",
      title: gt`Could not read file`,
      description: thrownErrorMessage(cause, m) ?? gt`Try again.`,
    });
  };
  // Each workspace mutation or manual refresh re-mints the file's URL and its embedded images' URLs.
  // SCIENT-FORK:START — the existing watcher invalidates the bounded reader too.
  const assetRevision = withRefreshRevision(
    `${props.workspaceMutationId ?? ""}:${props.refreshKey}`,
    props.refreshRevision ?? 0,
  );
  const { assetUrl, reconnects } = useOpenAssetUrlState(
    props.environmentId,
    resource,
    assetRevision,
  );
  // SCIENT-FORK:END
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const contentRevision = JSON.stringify([
    props.environmentId,
    resource,
    assetUrl._tag === "Success" ? (assetUrl.fileRevision ?? props.workspaceMutationId) : null,
    props.refreshKey,
    revision,
    props.refreshRevision ?? 0,
  ]);
  const [loaded, setLoaded] = useState<{
    revision: string;
    url: string;
    reconnects: number;
  } | null>(null);
  const [finishedUrl, setFinishedUrl] = useState<string | null>(null);
  if (
    assetUrl._tag === "Success" &&
    !assetUrl.waiting &&
    (loaded?.revision !== contentRevision ||
      (loaded.reconnects !== reconnects && loaded.url !== finishedUrl))
  ) {
    setLoaded({ revision: contentRevision, url: assetUrl.url, reconnects });
  }
  if (assetUrl._tag === "Failure")
    return (
      <FileSurfaceFailure
        title={gt`Couldn't open this file`}
        description={gt`Scient couldn't load this file.`}
        onRetry={() => {
          setRevision((value) => value + 1);
          void refreshAssetUrl().catch(showError);
        }}
      />
    );
  if (assetUrl._tag !== "Success" || loaded === null) return <FileSurfaceLoading />;
  // An unchanged file keeps its URL through a reconnect, so the count is what loads it again.
  const src = `${loaded.url}${loaded.url.includes("?") ? "&" : "?"}revision=${encodeURIComponent(`${loaded.revision}:${loaded.reconnects}`)}`;
  const retry = () => {
    void refreshAssetUrl()
      .then(() => setRevision((value) => value + 1))
      .catch(showError);
  };
  return (
    <LargeFilePreview
      key={`${src}:${revision}`}
      src={src}
      onLoad={() => setFinishedUrl(loaded.url)}
      name={props.name}
      preview={props.preview}
      sizeBytes={props.sizeBytes}
      delimiter={props.delimiter}
      markdownCwd={props.markdownCwd}
      threadRef={props.threadRef}
      isLocalFile={isLocalFile}
      workspaceMutationId={assetRevision}
      copyContents={props.copyContents}
      onRetry={retry}
      onPostRender={props.onPostRender}
      revealLine={props.revealLine}
      revealRequestId={props.revealRequestId}
      wordWrap={props.wordWrap}
      {...(props.onQuoteSelection ? { onQuoteSelection: props.onQuoteSelection } : {})}
    />
  );
}
