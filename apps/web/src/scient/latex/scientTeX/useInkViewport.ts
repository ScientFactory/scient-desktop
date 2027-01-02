import { createMathRenderer } from "./mathRenderer";
import "../mathCommandCompletion.css";
import { trackProjectHistory } from "./inkProjectHistory";
import { trackInkHistory } from "./inkSavedHistory";
import { inkClipboardPort } from "./inkClipboardPort";
import { highlightListing } from "./inkListing";
import { useInkSourceDrawer } from "./useInkSourceDrawer";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useGT } from "gt-react";
import {
  mountInk,
  type InkPoint,
  type InkControls,
  type InkPageMetrics,
  type InkViewState,
} from "@scientfactory/ink";
import { randomUUID } from "~/lib/utils";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  isCitationOpenClick,
  latexCitationOpenItems,
  latexQuoteBefore,
} from "../latexCitationOpen";
import {
  projectSelectionRange,
  sameProjectFile,
  type VisualProjectSource,
} from "../latexProjectRanges";
import { uploadLatexImage } from "../imageUpload";
import { readerValue } from "./readerValue";
import { isRecoveryUnstored, parkUnappliedInput } from "./visualRecovery";
import type { LatexVisualEditorProps } from "./LatexVisualEditor";
import {
  useInkDocument,
  useInkSourceSync,
  whenInkClean,
  type InkDocumentOptions,
} from "./useInkDocument";
import { useInkInsertion } from "./useInkInsertion";
import { useInkPaper } from "./useInkPaper";
const EMPTY_INK_STATE: InkViewState = {
  active: null,
  selectionStart: 0,
  selectionEnd: 0,
  multiBlock: false,
  selectedText: "",
  selectedWords: null,
  totalWords: 0,
  math: false,
  paragraph: true,
  listing: false,
  listingInfo: null,
  figure: false,
  figureWidth: null,
  blockKind: null,
  title: false,
  heading: null,
  list: null,
  statement: null,
  alignment: null,
  callout: null,
  table: null,
  styles: [],
  actions: [],
  canUndo: false,
  canRedo: false,
  pageCount: 1,
  outline: [],
  state: "clean",
};

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameToolbarInkState(a: InkViewState, b: InkViewState): boolean {
  return (
    a.active?.block === b.active?.block &&
    a.canUndo === b.canUndo &&
    a.canRedo === b.canRedo &&
    a.pageCount === b.pageCount &&
    a.state === b.state &&
    a.math === b.math &&
    a.paragraph === b.paragraph &&
    a.listing === b.listing &&
    a.listingInfo?.framed === b.listingInfo?.framed &&
    a.listingInfo?.numbered === b.listingInfo?.numbered &&
    a.figure === b.figure &&
    a.figureWidth === b.figureWidth &&
    a.blockKind === b.blockKind &&
    a.title === b.title &&
    a.multiBlock === b.multiBlock &&
    a.list === b.list &&
    a.alignment === b.alignment &&
    a.callout === b.callout &&
    a.outline === b.outline &&
    a.heading?.level === b.heading?.level &&
    a.heading?.number === b.heading?.number &&
    a.heading?.numbered === b.heading?.numbered &&
    a.statement?.label === b.statement?.label &&
    a.statement?.environment === b.statement?.environment &&
    a.table?.row === b.table?.row &&
    a.table?.column === b.table?.column &&
    a.table?.rowCount === b.table?.rowCount &&
    a.table?.columnCount === b.table?.columnCount &&
    a.table?.alignment === b.table?.alignment &&
    sameStringArray(a.styles, b.styles) &&
    sameStringArray(a.actions, b.actions)
  );
}

function useInkSourceNavigation(
  settings: LatexVisualEditorProps,
  { session, reveal, bindingRef, canOpen }: ReturnType<typeof useInkDocument>,
) {
  const lastNavRequestId = useRef<number | null>(null);
  const handleBlockFocus = useStableCallback((blockIndex: number) => {
    if (!settings.onRevealSource || !settings.resolveSourceOwner) return;
    const from = session.offsetOfBlock(blockIndex);
    const source = session.current().source;
    const owner =
      settings.resolveSourceOwner(source, from, from) ??
      (from < source.length ? settings.resolveSourceOwner(source, from, from + 1) : null);
    if (owner) settings.onRevealSource(owner);
  });

  const handlePointFocus = useStableCallback((point: InkPoint) => {
    if (!settings.onRevealSource || !settings.resolveSourceOwner) return;
    const range = session.offsetOfPoint(point);
    if (!range) return;
    const source = session.current().source;
    const owner =
      settings.resolveSourceOwner(source, range.from, range.to) ??
      (range.from < source.length
        ? settings.resolveSourceOwner(source, range.from, range.from + 1)
        : null);
    if (owner) settings.onRevealSource(owner);
  });

  const handleDoubleClickPoint = useStableCallback(
    (
      point: InkPoint,
      endCaret: number,
      modifiers: { readonly altKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean },
    ) => {
      const range = session.offsetOfPoint(point, endCaret);
      if (!range) return;
      if (settings.onRevealSource && settings.resolveSourceOwner) {
        const source = session.current().source;
        const owner =
          settings.resolveSourceOwner(source, range.from, range.to) ??
          (range.from < source.length
            ? settings.resolveSourceOwner(source, range.from, range.from + 1)
            : null);
        if (owner) {
          settings.onRevealSource({ ...owner, precise: true });
          return;
        }
      }
      if (modifiers.altKey) {
        reveal(range.from);
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scroll and focus the target block when navigating from Source to Visual
  useEffect(() => {
    const target = settings.sourceNavigationTarget;
    if (!canOpen || !target || target.requestId === lastNavRequestId.current) return;
    lastNavRequestId.current = target.requestId;
    const blockIndex = session.blockForOffset(target.from);
    if (blockIndex !== null) bindingRef.current?.goToBlock(blockIndex);
  }, [bindingRef, canOpen, session, settings.sourceNavigationTarget]);

  return { handleBlockFocus, handlePointFocus, handleDoubleClickPoint };
}

export function useInkViewport(options: InkDocumentOptions) {
  const { settings, setNotice } = options;
  const gt = useGT();
  const doc = useInkDocument(options);
  const { prepareCommand, prepareResult } = useInkInsertion(options, doc);
  const { session, readOnly, bindingRef, canOpen } = doc;
  const { handleBlockFocus, handlePointFocus, handleDoubleClickPoint } = useInkSourceNavigation(
    settings,
    doc,
  );
  const followCitation = useStableCallback<
    Parameters<NonNullable<InkControls["followCitation"]>>,
    ReturnType<NonNullable<InkControls["followCitation"]>>
  >((citation, index, event, reading) => {
    const opener = settings.citationOpener;
    if (!opener) return;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    if (
      event instanceof MouseEvent &&
      !isCitationOpenClick(event) &&
      !(plain && event.button === 0 && (reading || (event.detail === 0 && event.type === "click")))
    )
      return;
    const target = session.citationTarget(citation);
    if (!target) return;
    const clicked = index === null ? null : (target.keys.split(",")[index]?.trim() ?? null);
    const items = latexCitationOpenItems(target.keys, target.notes, clicked);
    if (!opener.opens(items)) return;
    return (at) => opener.open(items, latexQuoteBefore(target.before()), at);
  });
  const paperHostRef = useRef<HTMLDivElement | null>(null);
  const [targets, setTargets] = useState(new Map<number, HTMLElement>());
  const [referenceReturn, setReferenceReturn] = useState<{ back: () => void } | null>(null);
  const [artworkTargets, setArtworkTargets] = useState(new Map<string, HTMLElement>());
  const [livePage] = useState(() => readerValue(1));
  const [drafts] = useState(() => readerValue(false));
  const [pageCount, setPageCount] = useState(1);
  const [inkState, setInkState] = useState<InkViewState>(EMPTY_INK_STATE);

  const { draftKey, registerBackgroundCommit, registerFinishEditing, liveHistory } = settings;

  const pending = useRef({ field: false, drawer: false });
  const report = useStableCallback((kind: "field" | "drawer", value: boolean) => {
    pending.current[kind] = value;
    const dirty = pending.current.field || pending.current.drawer;
    drafts.set(dirty);
    settings.onLocalDraftChange?.(dirty);
  });
  const drawerDraft = useStableCallback((value: boolean) => report("drawer", value));
  const { handleInspectBlock, toggleSource, toggleRef, sourceDrawer, artworkContext, checkpoint } =
    useInkSourceDrawer(doc, setNotice, draftKey, drawerDraft);
  const editing = useStableCallback((value: boolean) => settings.onEditingChange(value));
  const draft = useStableCallback((value: boolean) => report("field", value));
  const opened = useStableCallback(() =>
    settings.onOpenResult?.({ outcome: session.editable ? "editable" : "source-only-content" }),
  );

  const [labels] = useState(() => ({
    commands: gt`Editing commands`,
    bold: gt`Bold`,
    italic: gt`Italic`,
    underline: gt`Underline`,
    alignLeft: gt`Align left`,
    alignCenter: gt`Center column`,
    alignRight: gt`Align right`,
    power: gt`Superscript`,
    subscript: gt`Subscript`,
    split: gt`Split paragraph`,
    joinPrevious: gt`Join previous paragraph`,
    joinNext: gt`Join next paragraph`,
    fraction: gt`Insert fraction`,
    root: gt`Insert square root`,
    addRow: gt`Add row`,
    addColumn: gt`Add column`,
    deleteRow: gt`Delete row`,
    deleteColumn: gt`Delete column`,
    mergeRight: gt`Merge right`,
    unmerge: gt`Split cell`,
    failed: gt`This change is unavailable here.`,
    numerator: gt`Numerator`,
    denominator: gt`Denominator`,
    row: gt`Row`,
    column: gt`Column`,
  }));
  const writing = gt`Paragraph`;
  const formula = gt`Formula`;
  const protectedContent = gt`Open protected content in Source`;
  const unstored = gt`Recovery storage is full. Copy your text before leaving.`;
  const refused = gt`Edit not applied. A copy is saved in recovery.`;

  const handlePaperDrop = useStableCallback((event: DragEvent) => {
    if (readOnly) return;
    const files = Array.from(event.dataTransfer?.files ?? []).filter(
      (file) =>
        /\.(?:png|jpe?g|pdf)$/iu.test(file.name) ||
        file.type === "image/png" ||
        file.type === "image/jpeg",
    );
    if (!files.length) return;
    event.preventDefault();
    if (!(settings.environmentId && settings.cwd && settings.rootRelativePath)) {
      setNotice(gt`Choose a root document before inserting a figure.`);
      return;
    }
    const envId = settings.environmentId;
    const cwd = settings.cwd;
    const docPath = settings.rootRelativePath;
    void (async () => {
      let pending = prepareCommand();
      for (const [index, file] of files.entries()) {
        if (!pending) return;
        try {
          const uploaded = await uploadLatexImage(envId, {
            cwd,
            documentRelativePath: docPath,
            file,
          });
          const caption = file.name.replace(/\.[^.]+$/u, "").replace(/[_-]+/gu, " ");
          const ok = pending.insert({
            kind: "insertFigure",
            path: uploaded.relativePath,
            caption,
            width: "0.8\\linewidth",
          });
          if (!ok) return;
          if (index + 1 < files.length) pending = prepareCommand();
        } catch {
          setNotice(gt`Could not import the image. Use a PNG or JPEG under 20 MB.`);
        }
      }
    })();
  });
  const initialReadOnly = useRef(readOnly);
  const setupSource = settings.sourceSnapshot.setupSource;

  const paper = useInkPaper(setupSource, bindingRef, draftKey);
  const { visualScroll, watchPosition, zoom, syncZoomFrame, pageMetricsKey, initialPageMetrics } =
    paper;
  const handlePageChange = useStableCallback((page: number, count: number) => {
    livePage.set(page);
    setPageCount((current) => (current === count ? current : count));
  });

  const handleLayoutChange = useStableCallback((totalHeight?: number) => {
    syncZoomFrame(zoom, totalHeight);
  });

  // oxlint-disable-next-line t3code/no-manual-memo -- keep one stable paper host connector so Ink stays mounted across rerenders
  const connectPaper = useCallback((element: HTMLDivElement | null) => {
    paperHostRef.current = element;
    return () => {
      if (paperHostRef.current === element) paperHostRef.current = null;
    };
  }, []);

  // An in-place rename changes the recovery key without replacing the
  // document. Keep the live selection, composition and scroll container.
  const onUnavailable = useStableCallback(() => setNotice(labels.failed));
  const recoveryKey = useStableCallback(() => draftKey);
  const initialSessionRef = useRef(session);
  const mountedSessionRef = useRef<typeof session | null>(null);
  // The host can be ahead of the displayed paper during a worker refresh.
  // Keep the span map that actually supplied the live selection.
  const mountedProject = useRef<VisualProjectSource | null>(null);
  const readProject = doc.read;
  const inProject = !!settings.readLiveProject;
  const rememberProject = useStableCallback(() => {
    const id = mountedSessionRef.current?.current().id;
    if (!id || !inProject || mountedProject.current?.editorSnapshot.id === id) return;
    const project = readProject();
    if (project?.editorSnapshot.id === id) mountedProject.current = project;
  });

  useImperativeHandle(settings.focusProse, () => () => bindingRef.current?.focus(), [bindingRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind one Ink engine viewport directly inside VisualPaper
  useLayoutEffect(() => {
    if (!canOpen || !paperHostRef.current || !visualScroll.current) return;
    let held: ReturnType<typeof parkUnappliedInput> | null = null;
    const id = randomUUID();
    const initialSession = initialSessionRef.current;
    const view = mountInk(paperHostRef.current, initialSession.paper, {
      toolbar: false,
      onUnavailable,
      renderMath: createMathRenderer(),
      clipboardPort: inkClipboardPort(),
      scrollContainer: visualScroll.current,
      pageMetrics: initialPageMetrics.current,
      readOnly: initialReadOnly.current,
      onPageChange: handlePageChange,
      onLayoutChange: handleLayoutChange,
      onBlockFocus: handleBlockFocus,
      onPointFocus: handlePointFocus,
      onDoubleClickPoint: handleDoubleClickPoint,
      followCitation,
      onInspectBlock: handleInspectBlock,
      onReferenceReturn: setReferenceReturn,
      labels,
      figures: setTargets,
      artworks: setArtworkTargets,
      highlightListing,
      writing,
      formula,
      protectedContent,
      refused,
      unstored,
      editing,
      hold(value) {
        if (value !== null) held = parkUnappliedInput(recoveryKey(), value, id, held);
        else held = null;
        draft(value !== null);
        return !held || !isRecoveryUnstored(held);
      },
    });
    bindingRef.current = view;
    mountedSessionRef.current = initialSession;
    syncZoomFrame();
    const unwatch = watchPosition(visualScroll.current);
    const initialSnap = view.snapshot();
    setInkState(initialSnap);
    setPageCount(view.pageCount());
    livePage.set(view.page());
    const unsubscribe = view.subscribe(() => {
      const next = view.snapshot();
      if (next.active) rememberProject();
      setInkState((prev) => (sameToolbarInkState(prev, next) ? prev : next));
      setPageCount((current) => (current === next.pageCount ? current : next.pageCount));
    });
    opened();
    return () => {
      unwatch();
      unsubscribe();
      bindingRef.current = null;
      mountedSessionRef.current = null;
      mountedProject.current = null;
      view.unmount();
      if (held && !isRecoveryUnstored(held)) draft(false);
      editing(false);
    };
  }, [
    bindingRef,
    initialPageMetrics,
    rememberProject,
    visualScroll,
    watchPosition,
    canOpen,
    recoveryKey,
    onUnavailable,
    editing,
    draft,
    opened,
    labels,
    writing,
    formula,
    protectedContent,
    refused,
    unstored,
    handlePageChange,
    handleLayoutChange,
    handleBlockFocus,
    handlePointFocus,
    handleDoubleClickPoint,
    followCitation,
    handleInspectBlock,
    syncZoomFrame,
    livePage,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- swap updated Scientex sessions into the mounted Ink viewport in place
  useLayoutEffect(() => {
    initialSessionRef.current = session;
    const view = bindingRef.current;
    if (!canOpen || !view || mountedSessionRef.current === session) return;
    return whenInkClean(view, () => {
      const previous = mountedSessionRef.current;
      const before = mountedProject.current;
      const after = readProject();
      mountedProject.current = null;
      mountedSessionRef.current = session;
      // A worker may have been projecting for a while. Keep the position
      // the reader reached in the meantime, even after a failed retry.
      const top = view.scrollTop();
      view.replaceDocument(session.paper, (oldIndex, newIndex) => {
        if (!before && !inProject) return true;
        if (!previous || !before || !after) return false;
        const first = previous.blockSource(oldIndex);
        const second = session.blockSource(newIndex);
        if (!first || !second) return false;
        const a = projectSelectionRange(before, previous.current().id, first)?.physical;
        const b = projectSelectionRange(after, session.current().id, second)?.physical;
        return sameProjectFile(a, b);
      });
      syncZoomFrame();
      view.setScrollTop(top);
      const nextSnap = view.snapshot();
      setInkState(nextSnap);
      setPageCount(view.pageCount());
      livePage.set(view.page());
    });
  }, [bindingRef, canOpen, session, syncZoomFrame, livePage, readProject, inProject]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep Ink's read-only state synchronized with document permissions and recovery offers
  useLayoutEffect(() => {
    initialReadOnly.current = readOnly;
    bindingRef.current?.setReadOnly(readOnly);
  }, [bindingRef, readOnly]);

  const appliedMetricsKey = useRef(pageMetricsKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync page geometry changes into the mounted Ink viewport
  useLayoutEffect(() => {
    if (!canOpen) return;
    if (appliedMetricsKey.current === pageMetricsKey) return;
    appliedMetricsKey.current = pageMetricsKey;
    bindingRef.current?.syncLayout(JSON.parse(pageMetricsKey) as InkPageMetrics);
    syncZoomFrame();
  }, [bindingRef, canOpen, pageMetricsKey, syncZoomFrame]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the current owner's save and history callbacks without rebuilding the viewport
  useLayoutEffect(() => {
    if (!canOpen) return;
    const inspect = () =>
      checkpoint.pending() ? "unconverted" : (bindingRef.current?.state() ?? "unconverted");
    const commit = () => {
      checkpoint.flush();
      return inspect();
    };
    registerBackgroundCommit?.({ inspect, commit });
    registerFinishEditing?.(() => commit() === "clean");
    if (settings.sourceOwner) {
      settings.sourceSession?.setHistoryOwner(settings.sourceOwner);
      liveHistory?.(
        (redo) => inspect() === "clean" && (bindingRef.current?.history(redo) ?? false),
      );
    }
    return () => {
      liveHistory?.(null);
      registerFinishEditing?.(null);
      registerBackgroundCommit?.(null);
    };
  }, [
    bindingRef,
    canOpen,
    checkpoint,
    registerBackgroundCommit,
    registerFinishEditing,
    liveHistory,
    settings.sourceOwner,
    settings.sourceSession,
  ]);

  const historyOwner = settings.sourceSession;
  const historyLease =
    settings.singleFileDocument === true && settings.sourceOwner
      ? settings.documentPersistence?.find(
          (lease) => lease.documentId === settings.sourceOwner?.documentId,
        )
      : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind durable history to the current physical lease for a single-file paper
  useLayoutEffect(() => {
    if (canOpen && historyOwner && historyLease)
      return trackInkHistory(draftKey, session, historyOwner, historyLease, () => {
        if (mountedSessionRef.current === session) bindingRef.current?.refreshHistory();
      });
  }, [bindingRef, canOpen, draftKey, historyLease, historyOwner, session]);

  // A new array of leases is supplied on every publication. Keep the
  // subscription across typing, rebind only when actual membership changes.
  const members =
    settings.singleFileDocument === false && settings.sourceOwner?.files
      ? JSON.stringify(settings.sourceOwner.files.map(({ path, documentId }) => [path, documentId]))
      : null;
  const projectInputs = useStableCallback(() => ({
    identity: settings.sourceOwner,
    leases: settings.documentPersistence,
  }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow the active physical project and its save acknowledgements
  useLayoutEffect(() => {
    if (!canOpen || !members || !historyOwner) return;
    const { identity, leases } = projectInputs();
    if (!identity || !leases) return;
    return trackProjectHistory(
      draftKey,
      session,
      historyOwner,
      identity,
      leases,
      readProject,
      () => {
        if (mountedSessionRef.current === session) bindingRef.current?.refreshHistory();
      },
    );
  }, [bindingRef, canOpen, draftKey, historyOwner, members, projectInputs, readProject, session]);

  useInkSourceSync(options, doc);
  return {
    doc,
    paper,
    setupSource,
    paperHostRef,
    targets,
    artworkTargets,
    artworkContext,
    referenceReturn,
    sourceDrawer,
    toggleSource,
    toggleRef,
    livePage,
    drafts,
    pageCount,
    inkState,
    editing,
    handlePaperDrop,
    prepareCommand,
    prepareResult,
    connectPaper,
  };
}
