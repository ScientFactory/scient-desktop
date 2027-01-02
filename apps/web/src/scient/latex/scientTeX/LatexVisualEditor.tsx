import { createContext, useContext, useEffect, useState, type Ref } from "react";
import { T, useGT } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AssetResource } from "@t3tools/contracts/assets";
import { useAssetUrlState } from "~/assets/assetUrls";
import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import type { LatexInputState } from "../latexDocumentInputs";
import { readLatexGraphicsPhysicalSize } from "../latexGraphicsImage";
import { LatexDocumentPreparation } from "../latexOpeningPresentation";
import { LatexResultFileDigests, latexPlacedImageUrl } from "../latexResultFileDigests";
import type {
  LatexEditorSourceSnapshot,
  LatexVisualEditOutcome,
  LatexVisualEditRequest,
} from "../latexSourceEditPlan";
import type { LatexVisualNavigation } from "../latexSourceNavigation";
import type { LatexSourceOwner, ResolveLatexSourceOwner } from "../latexSourceSelection";
import type { SourceOwner, SourceSessionHistory } from "../sourceSessionHistory";
import { FigureImage } from "../FigureImage";
import { figureCandidates, figureLayout, renderPdfFigure } from "./figurePreview";
import { InkEditor } from "./InkEditor";
import type { ReferenceFileCallbacks } from "./References";
import { useDocumentOpening } from "./useDocumentOpening";
import type { DocumentChange } from "./view";
import type { ProjectRecovery } from "./visualRecovery";

interface LatexVisualWorkspace {
  readonly draftKey: string;
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly relativePath: string | null;
}

const LatexGraphicsPathsContext = createContext<readonly string[]>([]);
const LatexRootContext = createContext<string | null>(null);

function LatexFigureImage(props: {
  readonly fitPreview?: boolean;
  readonly alt: string;
  readonly path: string;
  readonly width: string;
  readonly options?: string | undefined;
  readonly workspace: LatexVisualWorkspace;
}) {
  const rootRelativePath = useContext(LatexRootContext);
  const searchPaths = useContext(LatexGraphicsPathsContext);
  const candidates = figureCandidates(rootRelativePath, props.path, searchPaths);
  const identity = JSON.stringify([props.workspace.environmentId, props.workspace.cwd, candidates]);
  const [attempt, setAttempt] = useState({ identity, index: 0 });
  const candidateIndex = attempt.identity === identity ? attempt.index : 0;
  const relativePath = candidates[candidateIndex] ?? null;
  const resource: AssetResource | null =
    props.workspace.cwd === null || relativePath === null
      ? null
      : {
          _tag: "workspace-file",
          cwd: props.workspace.cwd,
          relativePath,
        };
  const asset = useAssetUrlState(props.workspace.environmentId, resource);
  const digests = useContext(LatexResultFileDigests);
  const imageUrl =
    asset._tag === "Success"
      ? latexPlacedImageUrl(asset.url, relativePath === null ? undefined : digests?.[relativePath])
      : null;
  const pdfUrl = relativePath && /\.pdf$/iu.test(relativePath) ? imageUrl : null;
  const [pdfPreview, setPdfPreview] = useState<{
    source: string;
    url: string;
    width: number;
    height: number;
  } | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [intrinsic, setIntrinsic] = useState<{ url: string; width: number; height: number } | null>(
    null,
  );
  const advanceCandidate =
    candidateIndex + 1 < candidates.length &&
    (asset._tag === "Failure" || (imageUrl !== null && failedUrl === imageUrl));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advance to next fallback image candidate asynchronously when current candidate fails
  useEffect(() => {
    if (!advanceCandidate) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setAttempt({ identity, index: candidateIndex + 1 });
    });
    return () => {
      cancelled = true;
    };
  }, [advanceCandidate, identity, candidateIndex]);
  const previewIdentity = JSON.stringify([
    props.workspace.environmentId,
    props.workspace.cwd,
    identity,
    props.path,
  ]);
  const [timedOutIdentity, setTimedOutIdentity] = useState<string | null>(null);
  const timedOut = timedOutIdentity === previewIdentity;
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const attachPreview = (element: HTMLElement | SVGElement | null) => {
    if (!element) return;
    const fallback = () => setTimedOutIdentity(previewIdentity);
    const retry = () => {
      setTimedOutIdentity(null);
      setFailedUrl(null);
      setAttempt({ identity, index: 0 });
      asset.refresh();
    };
    element.addEventListener("scient-latex-preview-fallback", fallback);
    element.addEventListener("scient-latex-preview-retry", retry);
    return () => {
      element.removeEventListener("scient-latex-preview-fallback", fallback);
      element.removeEventListener("scient-latex-preview-retry", retry);
    };
  };
  const request = timedOut || failedUrl === pdfUrl ? null : pdfUrl;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- PDF raster and blob lifetime follow the authorized file URL.
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void renderPdfFigure(
      request,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    ).then(
      ({ blob, width, height }) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setPdfPreview({ source: request, url: objectUrl, width, height });
      },
      () => {
        if (!controller.signal.aborted) setFailedUrl(request);
      },
    );
    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        setPdfPreview((current) => (current?.url === objectUrl ? null : current));
      }
    };
  }, [request]);
  const pdf = pdfPreview?.source === request ? pdfPreview : null;
  const authored = figureLayout(props.width, props.options, pdf);
  const previewUrl = pdfUrl ? (pdf?.url ?? null) : imageUrl;
  const graphics = props.fitPreview
    ? {
        ...authored,
        keepAspectRatio: true,
        height: authored.height ? "min(240px, " + authored.height + ")" : "240px",
        width: authored.width ? "min(100%, " + authored.width + ")" : "100%",
      }
    : authored;
  const trimIdentity = JSON.stringify(graphics.trim ?? null);
  const [physical, setPhysical] = useState<{
    url: string;
    size: { width: number; height: number } | null;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the image physical size over the environment connection, aborted when the URL changes
  useEffect(() => {
    if (trimIdentity === "null" || !imageUrl || pdfUrl) return;
    const controller = new AbortController();
    void readLatexGraphicsPhysicalSize(imageUrl, controller.signal).then(
      (size) => {
        if (!controller.signal.aborted) {
          setPhysical({ url: imageUrl, size });
          if (!size) setFailedUrl(imageUrl);
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setPhysical({ url: imageUrl, size: null });
          setFailedUrl(imageUrl);
        }
      },
    );
    return () => controller.abort();
  }, [imageUrl, trimIdentity, pdfUrl]);
  const failed =
    asset._tag === "Failure" ||
    (failedUrl !== null && (imageUrl === null || failedUrl === imageUrl)) ||
    timedOut ||
    Boolean(graphics.trim && physical?.url === imageUrl && !physical.size);
  return (
    <FigureImage
      graphics={graphics}
      attachPreview={attachPreview}
      imageUrl={pdfUrl ? (pdf?.url ?? null) : imageUrl}
      alt={props.alt || props.path}
      intrinsic={
        pdf ??
        (intrinsic?.url === imageUrl ? { width: intrinsic.width, height: intrinsic.height } : null)
      }
      size={pdf ?? (physical?.url === imageUrl ? physical.size : null)}
      failed={failed}
      loaded={loadedUrl === previewUrl}
      onReady={() => setLoadedUrl(previewUrl)}
      onError={() => setFailedUrl(imageUrl)}
      onMeasure={(size) => {
        if (!pdf && imageUrl) setIntrinsic({ url: imageUrl, ...size });
      }}
    />
  );
}

export type LatexVisualOpenResult =
  | { readonly outcome: "editable" | "source-only-content" }
  | {
      readonly outcome: "unavailable";
      readonly reason: "root-unresolved" | "source-truncated" | "source-read-only";
    }
  | {
      readonly outcome: "open-error";
      readonly reason:
        | "root-resolution"
        | "source-read"
        | "source-assembly"
        | "projection"
        | "recovery";
    };

export interface LatexVisualEditorProps {
  readonly compiledBibliography?: string | undefined;
  readonly bibliographyBuildTime?: number | null | undefined;
  readonly citationOpener?: import("../source/useLatexCitationOpener").LatexCitationOpener | null;
  stableOpening?: boolean;
  onOpenResult?: ((result: LatexVisualOpenResult) => void) | undefined;
  /** Confirms accepted reference edits through their owning file sessions. */
  readonly flushReferenceEdits?: (() => Promise<boolean>) | undefined;
  /** The assembled published source when the editor spans more than one file. */
  readonly confirmedReferenceSource?: (() => string | null) | undefined;
  readonly documentPersistence?: readonly MarkdownPersistenceLease[] | undefined;
  readonly onLocalDraftChange?: (pending: boolean, ordinaryTyping?: boolean) => void;
  readonly onProtectionChange?: (state: "memory" | "conflict" | "recovery" | null) => void;
  readonly draftKey: string;
  /**
   * Which editor this is. Defaults to `draftKey`; set it to keep the editor,
   * its history and selection when the storage key changes with an in-place
   * rename.
   */
  readonly editorInstanceKey?: string;
  readonly fileRevision: string;
  readonly source: string;
  readonly sourceSnapshot: LatexEditorSourceSnapshot;
  /** The project's assembly is incomplete: a reference shows its key until it is not. */
  readonly projectIncomplete?: boolean;
  /**
   * `onEdit` checks each edit of an incomplete project and refuses what depends on the files that
   * are not there. Text can then be typed; every other tool stays off. Without it an incomplete
   * project is read-only.
   */
  readonly checksPartialEdits?: boolean;
  readonly rootRelativePath?: string | null;
  readonly disabled: boolean;
  /** Only owner-approved changes reach the display. */
  readonly onDocumentChange?: (change: DocumentChange) => void;
  readonly onEdit: (request: LatexVisualEditRequest) => LatexVisualEditOutcome;
  /**
   * Reads project files an insertion is about to include, so the edit that includes them shows
   * their text at once. False when they could not be read in time.
   */
  readonly prepareIncludedFiles?: (paths: ReadonlyArray<string>) => Promise<boolean>;
  readonly canEditRoot?: boolean;
  readonly sourceSession?: SourceSessionHistory | undefined;
  readonly sourceOwner?: SourceOwner | undefined;
  readonly focusProse?: Ref<() => void>;
  readonly liveHistory?: SourceSessionHistory["registerHistory"] | undefined;
  readonly readLiveProject?: () => import("../latexProjectRanges").VisualProjectSource | null;
  /** False when the document is assembled from several files; recovery is then offered to read and copy only. */
  readonly singleFileDocument?: boolean;
  readonly projectRecovery?: ProjectRecovery;
  readonly onEditingChange: (editing: boolean) => void;
  readonly onOpenSource: () => void;
  readonly onOpenSourceAt?: (offset: number) => void;
  readonly resolveSourceOwner?: ResolveLatexSourceOwner;
  readonly onRevealSource?: ((owner: LatexSourceOwner) => void) | undefined;
  readonly sourceNavigationTarget?: LatexVisualNavigation | null | undefined;
  readonly onOpenFileSource?: (path: string, line?: number) => void;
  readonly referenceFiles?: ReferenceFileCallbacks | undefined;
  readonly sourceError?: string | null;
  readonly onOpenRoot?: (mode?: "source" | "visual") => void;
  readonly environmentId?: EnvironmentId | undefined;
  readonly cwd?: string | undefined;
  readonly relativePath?: string | undefined;
  readonly registerFinishEditing?: (finish: FinishLatexEditing | null) => void;
  /** Background saving: commit or inspect pending input without moving focus. */
  readonly registerBackgroundCommit?: (input: LatexBackgroundCommit | null) => void;
}

export type FinishLatexEditing = (reason?: "save") => boolean;

export interface LatexBackgroundCommit {
  readonly inspect: () => LatexInputState;
  readonly commit: () => LatexInputState;
}

export function LatexVisualEditor(props: LatexVisualEditorProps) {
  const gt = useGT();
  const {
    recoveryFailure,
    setRetry,
    ready,
    failure,
    recoveryPrepared,
    identity,
    setFailed,
    prepared,
    setRecoveryPrepared,
  } = useDocumentOpening(props);
  if (recoveryFailure)
    return (
      <div className="scient-latex-placeholder" role="status">
        <T>
          Visual could not read your retained writing. Its recovery copy is preserved; Source
          remains available.
        </T>
        <button type="button" onClick={() => setRetry((value) => value + 1)}>
          <T>Retry Visual</T>
        </button>
      </div>
    );
  if ((!ready && !failure) || recoveryPrepared?.identity !== identity)
    return <LatexDocumentPreparation />;
  if (!ready || !prepared)
    return (
      <div className="scient-latex-placeholder" role="status" aria-busy={!failure}>
        {failure
          ? gt`Visual could not convert this LaTeX document. Your source is unchanged.`
          : gt`Preparing Visual…`}
        <button type="button" className="scient-latex-mode-button" onClick={() => setFailed(null)}>
          <T>Retry Visual</T>
        </button>
        <button type="button" className="scient-latex-mode-button" onClick={props.onOpenSource}>
          <T>Open Source</T>
        </button>
      </div>
    );
  return (
    <InkEditor
      key={identity}
      settings={props}
      projection={prepared.projection}
      journalOffer={recoveryPrepared.offer}
      onJournalResolved={() =>
        setRecoveryPrepared((current) => (current === recoveryPrepared ? null : current))
      }
      renderFigure={(image, paths, inline) => (
        <LatexRootContext value={props.rootRelativePath ?? props.relativePath ?? null}>
          <LatexGraphicsPathsContext value={paths}>
            <LatexFigureImage
              {...image}
              fitPreview={!inline}
              workspace={{
                draftKey: props.draftKey,
                environmentId: props.environmentId ?? null,
                cwd: props.cwd ?? null,
                relativePath: props.relativePath ?? null,
              }}
            />
          </LatexGraphicsPathsContext>
        </LatexRootContext>
      )}
      onUnavailable={() =>
        setFailed({
          identity,
          source: props.source,
          setupSource: props.sourceSnapshot.setupSource,
        })
      }
    />
  );
}
