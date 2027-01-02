import type { SourceInsertion } from "@scientfactory/scientex";
import { useInkInsertActions } from "./useInkInsertActions";
import { createPortal } from "react-dom";
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { T, useGT, useMessages } from "gt-react";
import { ChevronUp, FileText, XIcon, CodeXml, CornerUpLeft } from "lucide-react";
import { type InkAction, type InkCommand } from "@scientfactory/ink";
import { useStableCallback } from "~/hooks/useStableCallback";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import {
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";
import { ScientTooltip } from "~/scient/presentation/ScientTooltip";
import { clampPdfPage, PDF_FIT_WIDTH_PADDING } from "../../pdf/pdfReaderModel";
import { TextMenuItems } from "../../writing/TextMenu";
import { DocumentReaderControls } from "../../writing/DocumentReaderControls";
import { DocumentFooter } from "../../writing/DocumentFooter";
import { ScientFindBar } from "../../writing/ScientFindBar";
import { ReaderBarHostContext } from "../../writing/readerBarHost";
import { WritingCommandIcon } from "../../writing/commandIcons";
import { WRITING_COMMAND_LABELS } from "../../writing/commandNames";
import { useFormattingRowVisible } from "../../writing/formattingRowPreference";
import {
  DockButton,
  DockCommandItem,
  DockDivider,
  DockMenu,
  DockOverflowRow,
} from "../../writing/dockChrome";
import { scientMarkdownShortcut } from "../../markdownEditor/shortcuts";
import { attachShortcutHost } from "../../keyboard/host";
import { menuShortcut } from "../../keyboard/presentation";
import {
  commandKeys,
  getKeyboardPreferences,
  subscribeKeyboardPreferences,
} from "../../keyboard/preferences";
import { labelKeys } from "../../keyboard/keys";
import { WritingShortcutsDialog } from "../../keyboard/WritingShortcutsDialog";
import { customMathEdit } from "../../keyboard/customMath";
import { commandEdit, mathCommand } from "../../math/input/catalog";
import type { MatrixEnvironment } from "../../math/input/matrix";
import { VisualWorkspace } from "../VisualWorkspace";
import { LatexInsertMenu, LatexInsertMenuContent } from "../LatexInsertMenu";
import { LatexMathMenuItems } from "../LatexMathMenuItems";
import { LatexLinkDialog } from "../LatexLinkDialog";
import { LatexFigureInsertDialog } from "../LatexFigureInsertDialog";
import { LatexResultPicker } from "../../results/LatexResultPicker";
import { LatexBibliographyDialog } from "../LatexBibliographyDialog";
import type { LatexDocumentSettingsSection } from "../LatexDocumentSettings";
import { LatexDocumentAuthoring } from "../latexAuthoringContext";
import { LocalArtworkContext } from "../ArtworkTools";
import { LatexTikzArtwork } from "./Artwork";
import { DocumentReferenceDialog, DocumentReferencesPanel } from "./documentTools";
import { DocumentSettings } from "./DocumentSettings";
import { bibliographyOptions } from "./bibliography";
import type { BibliographyCatalog, BibliographyDocument } from "./References";
import { bibliographyFromCatalog } from "./inkBibliography";
import { whenInkClean } from "./useInkDocument";
import {
  bibliographyChangePublished,
  mergeBibliographySourceEdit,
} from "../latexBibliographyModel";
import { updateLatexDocumentSettingsSource } from "../latexDocumentSettingsSource";
import { latexPreambleEnd } from "../latexSourceSyntax";
import {
  openTitleField as readTitleField,
  prepareLatexDocumentTitle,
  type LatexVisualDocument,
} from "../latexVisualDocument";
import { RecoveryOffer } from "./RecoveryOffer";
import { type JournalOffer } from "./visualTypingJournal";
import { latexOwnedSourcePatch } from "../latexSourceEditPlan";
import { SessionSurfaces, useWorkspaceSurfaces } from "./SessionSurfaces";
import { SymbolPicker } from "./SymbolPicker";
import { readerValue } from "./readerValue";
import { canApplyRecovery } from "./visualRecovery";
import type { LatexVisualEditorProps } from "./LatexVisualEditor";
import { useInkViewport } from "./useInkViewport";
import { useInkFind } from "./useInkFind";
import { useInkFormatting } from "./useInkFormatting";
import { InkObjectTools } from "./InkObjectTools";
function InkVisualNotice(props: { message: ReactNode; children: ReactNode }) {
  return (
    <div className="scient-latex-visual-notice" role="status" aria-live="polite">
      <Popover modal={false}>
        <PopoverTrigger
          render={<button type="button" className="scient-latex-visual-notice-text" />}
        >
          <span>{props.message}</span>
          <ChevronUp aria-hidden />
        </PopoverTrigger>
        <PopoverPopup side="top" align="start" width="md" padding="comfortable">
          <p className="text-xs">{props.message}</p>
          <div className="mt-2 flex flex-wrap gap-1">{props.children}</div>
        </PopoverPopup>
      </Popover>
      {props.children}
    </div>
  );
}

function InkReaderControls({
  position,
  ...props
}: Omit<ComponentProps<typeof DocumentReaderControls>, "page"> & {
  position: ReturnType<typeof readerValue<number>>;
}) {
  const page = useSyncExternalStore(position.subscribe, position.read, position.read);
  return <DocumentReaderControls {...props} page={Math.min(page, Math.max(1, props.pageCount))} />;
}

function InkDraftIndicator({ drafts }: { drafts: ReturnType<typeof readerValue<boolean>> }) {
  const gt = useGT();
  const pending = useSyncExternalStore(drafts.subscribe, drafts.read, drafts.read);
  return pending ? (
    <ScientTooltip content={gt`Editing draft: complete the field to update the LaTeX source.`}>
      <span className="scient-latex-footer-draft" aria-label={gt`Editing draft`}>
        •
      </span>
    </ScientTooltip>
  ) : null;
}

function InkEditingStatus({
  drafts,
  label,
  hint,
}: {
  drafts: ReturnType<typeof readerValue<boolean>>;
  label: string;
  hint: string;
}) {
  const gt = useGT();
  const pending = useSyncExternalStore(drafts.subscribe, drafts.read, drafts.read);
  return (
    <span className="sr-only" role="status">
      {[label, pending ? gt`Editing draft` : null, hint].filter(Boolean).join(". ")}
    </span>
  );
}

export function InkEditor({
  settings,
  projection,
  journalOffer,
  onJournalResolved,
  onUnavailable,
  renderFigure,
}: {
  renderFigure: (
    image: { path: string; alt: string; options: string; width: string },
    paths: string[],
    inline?: boolean,
  ) => ReactNode;
  settings: LatexVisualEditorProps;
  projection: LatexVisualDocument;
  journalOffer?: JournalOffer | undefined;
  onJournalResolved?: () => void;
  onUnavailable: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const ownerId = useId();
  const surfaces = useWorkspaceSurfaces();
  const readerHost = useContext(ReaderBarHostContext);

  const workspaceRef = useRef<HTMLDivElement>(null);
  const writingToolbar = useRef<HTMLDivElement>(null);
  const linkAnchor = useRef<HTMLDivElement>(null);
  const [writingRowVisible, setWritingRowVisible] = useFormattingRowVisible();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean | null>(null);
  const [shortcutHint, setShortcutHint] = useState("");
  const [insertOpen, setInsertOpen] = useState(false);
  const [mathPicker, setMathPicker] = useState(false);
  const [matrixEnvironment, setMatrixEnvironment] = useState<MatrixEnvironment>("bmatrix");
  const [activeObjectPosition, setActiveObjectPosition] = useState<string | null>(null);
  const [linkDialog, setLinkDialog] = useState<{ open: boolean; text: string } | null>(null);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [referenceMode, setReferenceMode] = useState<"reference" | "citation">("reference");
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [catalog, setCatalog] = useState<BibliographyCatalog>({ entries: [], unsaved: false });
  const dirtyBuild = useRef<{ time: number | null | undefined; bbl: string } | null>(null);
  const [referencesRequest, setReferencesRequest] = useState(0);
  const [bibliographyDialog, setBibliographyDialog] = useState<{ open: boolean } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<LatexDocumentSettingsSection | null>(null);
  const settingsSourceAfterCloseRef = useRef(false);
  const [titleMenuOpen, setTitleMenuOpen] = useState(false);
  const [titleDialog, setTitleDialog] = useState<ReturnType<typeof readTitleField>>(null);
  const [figureOpen, setFigureOpen] = useState(false);
  useSyncExternalStore(
    subscribeKeyboardPreferences,
    getKeyboardPreferences,
    getKeyboardPreferences,
  );
  const shortcutLabel = (id: string) =>
    commandKeys(id)
      .map((keys) => labelKeys(keys))
      .join(" / ");

  const {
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
    connectPaper,
  } = useInkViewport({
    settings,
    projection,
    journalOffer,
    onJournalResolved,
    onUnavailable,
    setNotice,
  });
  const {
    session,
    activeProjection,
    readOnly,
    bindingRef: binding,
    canOpen,
    readSelectedText,
    commitHostEdit,
    recovery,
    applyRecovery,
    discardRecovery,
    retryJournalImport,
  } = doc;
  const {
    visualScroll,
    zoomFrame,
    paperStage,
    zoomMode,
    layout,
    documentLanguage,
    headingStyles,
    shownWidth,
    zoom,
    paperStyle,
    changeZoom,
    fitWidth,
  } = paper;
  // Reuse the References panel's revision-aware bibliography leases even
  // while the panel is closed. Never read a separate, potentially stale file.
  const external = /\\(?:bibliography|printbibliography)\b/u.test(setupSource);
  const ieee = /\\bibliographystyle\s*\{IEEEtran(?:S|N|SA|SN)?\}/iu.test(setupSource);
  const bbl = settings.compiledBibliography;
  const buildTime = settings.bibliographyBuildTime;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize linked files and the current build with Ink without creating a document edit
  useEffect(() => {
    if (!canOpen || !external) return;
    // The old build can still be published between a file save and the
    // coordinator's next status update. Never reinstate its stale entries.
    if (catalog.unsaved && bbl) dirtyBuild.current = { time: buildTime, bbl };
    const stale = dirtyBuild.current?.bbl === bbl && dirtyBuild.current?.time === buildTime;
    const data = bibliographyFromCatalog(
      catalog.entries.flatMap((entry) => entry.bibtex ?? []),
      catalog.unsaved || stale ? undefined : bbl,
      ieee,
    );
    const view = binding.current;
    return whenInkClean(view, () => {
      if (session.setBibliography(data)) view?.refreshGeneratedContent();
    });
  }, [external, ieee, bbl, buildTime, canOpen, binding, session, catalog]);
  const hasFigureWorkspace = Boolean(
    settings.cwd && settings.environmentId && (settings.rootRelativePath || settings.relativePath),
  );
  // Command dispatch through Ink
  const runAction = useStableCallback((action: InkAction) => {
    if (readOnly) return false;
    const view = binding.current;
    if (!view) return false;
    view.focus({ preventScroll: true });
    const ok = view.apply(action);
    if (!ok) setNotice(gt`This change is unavailable here.`);
    return ok;
  });

  const runInkCommand = useStableCallback((cmd: InkCommand, failureMessage?: string) => {
    if (readOnly) return false;
    const ok = binding.current?.command(cmd) ?? false;
    if (!ok) setNotice(failureMessage ?? gt`This change is unavailable here.`);
    return ok;
  });

  const undo = useStableCallback(() => {
    if (readOnly) return;
    binding.current?.history(false);
    binding.current?.focus({ preventScroll: true });
  });
  const redo = useStableCallback(() => {
    if (readOnly) return;
    binding.current?.history(true);
    binding.current?.focus({ preventScroll: true });
  });

  const hasAction = (action: InkAction) => inkState.actions.includes(action);
  const returnToEditor = useStableCallback((outside?: boolean) => {
    if (!outside) binding.current?.focus({ preventScroll: true });
  });

  // Placing a result takes time and can rewrite files the paper already includes. Ink keeps the
  // caret when its own paragraph is untouched; otherwise it has none, and would start at the top.
  const readCaret = useStableCallback(() => {
    const at = binding.current?.readSelection();
    return {
      draft: settings.draftKey,
      root: settings.rootRelativePath,
      block: at?.active?.block,
      source: at?.active
        ? session.paper.blockIdentity?.(at.active.block)
        : session.current().source,
      field: at?.active?.field,
      start: at?.selectionStart,
      end: at?.selectionEnd,
    };
  });
  const [resultCaret, setResultCaret] = useState<ReturnType<typeof readCaret> | null>(null);
  const resultCaretKept = useStableCallback(() => {
    const next = readCaret();
    return (
      resultCaret !== null &&
      next.draft === resultCaret.draft &&
      next.root === resultCaret.root &&
      next.block === resultCaret.block &&
      next.source === resultCaret.source &&
      next.field === resultCaret.field &&
      next.start === resultCaret.start &&
      next.end === resultCaret.end
    );
  });
  const readResultSetup = useStableCallback(() => session.current().setupSource);
  const insertResult = useStableCallback((result: SourceInsertion) => {
    const view = binding.current;
    if (settings.canEditRoot === false && (result.preamble || result.packages.length)) return false;
    if (readOnly || view?.state() !== "clean") return false;
    if (!view.readSelection().active) view.focus({ preventScroll: true });
    const { active, multiBlock, selectionEnd } = view.readSelection();
    return (
      !!active &&
      !multiBlock &&
      session.insertSource({ point: active, end: selectionEnd }, result, session.current())
    );
  });

  const {
    findOpen,
    closeFind,
    showFind,
    setSearchFocus,
    findController,
    findSnapshot,
    headerSearch,
    runReaderAction,
  } = useInkFind(binding, readOnly, zoom, changeZoom);
  const tools = { inkState, readOnly, hasAction, runAction, runInkCommand };
  const { newHeadingNumbered, writingTextTools, writingTextContents, listMenu, writingListTools } =
    useInkFormatting(tools, paper);
  const insertTable = useStableCallback((rows: number, columns: number) => {
    if (readOnly) return;
    const ok = binding.current?.command({ kind: "insertTable", rows, columns });
    if (!ok) setNotice(gt`This change is unavailable here.`);
  });

  const mathActive = inkState.math;

  const docInsertActions = useInkInsertActions(tools, {
    setup: activeProjection.setup,
    canInsertFigure: Boolean(settings.environmentId && settings.cwd && settings.rootRelativePath),
    readSelectedText,
    openFigure: () => setFigureOpen(true),
    hasResults: Boolean(settings.environmentId && settings.cwd),
    openResult: () => setResultCaret(readCaret()),
    openReference(mode) {
      setReferenceMode(mode);
      setReferenceOpen(true);
    },
    openLink: (text) => setLinkDialog({ open: true, text }),
    openBibliography: () => setBibliographyDialog({ open: true }),
  });

  // Keyboard shortcuts wired to Ink and Visual controls
  const shortcutAction = useStableCallback((id: string) => {
    if (id.startsWith("pdf.")) return runReaderAction(id);
    if (id === "latex.shortcuts") {
      setShortcutsOpen(true);
      return true;
    }
    if (id === "latex.outline") {
      setNavigationOpen((open) => !open);
      return true;
    }
    if (id === "latex.selectionScopeExpand") {
      return binding.current?.selectAll() ?? false;
    }
    if (readOnly) return false;
    if (id === "latex.bold") return runAction("bold");
    if (id === "latex.italic") return runAction("italic");
    if (id === "latex.underline") return runAction("underline");
    if (id === "latex.strike") return runAction("strike");
    if (id === "latex.inlineCode") return runAction("code");
    if (id === "latex.clearFormatting") return runAction("clearFormatting");
    if (id === "latex.link") {
      if (mathActive) return false;
      setLinkDialog({ open: true, text: readSelectedText() });
      return true;
    }
    if (id === "latex.paragraph") return runAction("paragraph");
    if (id === "latex.section")
      return runAction(newHeadingNumbered ? "heading1" : "heading1Unnumbered");
    if (id === "latex.subsection")
      return runAction(newHeadingNumbered ? "heading2" : "heading2Unnumbered");
    if (id === "latex.subsubsection")
      return runAction(newHeadingNumbered ? "heading3" : "heading3Unnumbered");
    if (id === "latex.bulletList") return runAction("bulletList");
    if (id === "latex.orderedList") return runAction("orderedList");
    if (id === "latex.table") {
      insertTable(2, 2);
      return true;
    }
    if (id === "math.palette") {
      setMathPicker(true);
      return true;
    }
    if (id === "math.inline") return runAction("inlineMath");
    if (id === "math.display") return runAction("displayMath");
    if (id.startsWith("math.")) {
      const cmd = mathCommand(id);
      const custom = getKeyboardPreferences().preferences.customMath?.find(
        (entry) => entry.id === id,
      );
      if (!cmd && !custom) return false;
      const selected = binding.current?.snapshot().selectedText ?? "";
      const edit = custom
        ? customMathEdit(custom, selected, { from: 0, to: selected.length })
        : commandEdit(cmd!, selected, { from: 0, to: selected.length });
      return Boolean(
        binding.current?.command({ kind: "insertMath", notation: edit.insert, display: false }),
      );
    }
    return false;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attach latex, math and reader shortcuts to the Visual workspace
  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace || !canOpen) return;
    return attachShortcutHost(workspace, ["latex", "math", "pdf"], {
      capture: true,
      feedback: setShortcutHint,
      accepts: (event, command) => {
        if (binding.current?.state() === "composing") return false;
        const target = event.target;
        if (!(target instanceof Element)) return false;
        if (command === "pdf.find") return true;
        const inPaper = Boolean(paperHostRef.current?.contains(target));
        if (inPaper) return true;
        return !target.closest("input, textarea, select, math-field");
      },
      execute: (id) => shortcutAction(id),
    });
  }, [binding, paperHostRef, canOpen, shortcutAction]);

  const applyBibliographyDocument = useStableCallback(
    async (id: string, expected: string, next: string) => {
      if (readOnly || binding.current?.state() !== "clean") return false;
      const current = session.current().source;
      const confirm = async () => {
        if ((await settings.flushReferenceEdits?.()) !== true) return false;
        const path = id === "root" ? settings.rootRelativePath : settings.relativePath;
        const published = settings.confirmedReferenceSource
          ? settings.confirmedReferenceSource()
          : settings.documentPersistence
              ?.find((lease) => lease.target.relativePath === path)
              ?.getSnapshot().baselineSource;
        return (
          published != null && bibliographyChangePublished(expected, next, published, "bibitem")
        );
      };
      if (id === "root") {
        const root = session.current().rootSource;
        const merged = root && mergeBibliographySourceEdit(expected, next, root, "bibitem");
        if (!settings.canEditRoot || !merged) return false;
        return (
          commitHostEdit({ source: current, patches: [], root: merged.edit }) && (await confirm())
        );
      }
      const merged = mergeBibliographySourceEdit(expected, next, current, "bibitem");
      if (merged === null || !commitHostEdit(merged.edit)) return false;
      return confirm();
    },
  );

  if (!canOpen) return null;

  const insertMenuProps = {
    actions: docInsertActions,
    disabled: readOnly,
    unavailableReason: mathActive
      ? gt`Finish editing math to insert a document element. Math tools remain in Math.`
      : undefined,
    onInsertTable: insertTable,
    onReturnFocus: () => binding.current?.focus({ preventScroll: true }),
  };
  const writingInsertTools = (
    <div ref={linkAnchor} className="scient-latex-toolbar-group">
      <LatexInsertMenu {...insertMenuProps} />
      <DockDivider />
    </div>
  );
  const writingRowAnchors = (
    <LatexInsertMenu
      {...insertMenuProps}
      anchorOnly
      open={insertOpen && !readOnly}
      onOpenChange={setInsertOpen}
    />
  );

  const writingMathItems = (
    <LatexMathMenuItems
      placement={mathActive ? "inline-math" : ""}
      disabled={readOnly}
      displayAvailable={!mathActive && hasAction("displayMath")}
      onPlacement={(display) => runAction(display ? "displayMath" : "inlineMath")}
      onAligned={() => runAction("aligned")}
      matrixEnvironment={matrixEnvironment}
      onMatrixEnvironment={setMatrixEnvironment}
      onCases={() => runAction("cases")}
      onInsert={(choice) => {
        const env = choice.environment;
        if (env === "aligned") {
          runAction("aligned");
          return;
        }
        if (env === "cases") {
          runAction("cases");
          return;
        }
        const matrixEnv = env === "smallmatrix" ? "matrix" : env;
        if (
          !binding.current?.command({
            kind: "insertMatrix",
            environment: matrixEnv,
            rows: choice.rows,
            columns: choice.columns,
            display: choice.display,
          })
        )
          setNotice(gt`This change is unavailable here.`);
      }}
      onBrackets={(choice) => {
        if (
          !binding.current?.command({
            kind: "insertBrackets",
            left: choice.left,
            right: choice.right,
            size: choice.size,
          })
        )
          setNotice(gt`This change is unavailable here.`);
      }}
      onSymbols={() => setMathPicker(true)}
    />
  );
  const writingMathBar = (
    <>
      <DockMenu
        commandScope="latex"
        label={gt`Math`}
        icon={
          <span className="text-[13px]">
            <T>Math</T>
          </span>
        }
        disabled={readOnly}
        popupClassName="w-max [&_[role=menuitem]]:whitespace-nowrap [&_[role=menuitemradio]]:whitespace-nowrap"
      >
        {writingMathItems}
      </DockMenu>
      <DockDivider />
    </>
  );

  const bibliographyDocuments: BibliographyDocument[] = [
    {
      id: "document",
      path: settings.relativePath ?? gt`Current document`,
      source: settings.source,
      kind: "bibitem",
      readOnly,
      apply: (expected, next) => applyBibliographyDocument("document", expected, next),
    },
  ];
  if (
    !settings.source.includes("\\begin{document}") &&
    settings.sourceSnapshot.rootSource &&
    settings.sourceSnapshot.rootSource !== settings.source
  ) {
    bibliographyDocuments.push({
      id: "root",
      path: settings.rootRelativePath ?? gt`Root document`,
      source: settings.sourceSnapshot.rootSource,
      kind: "bibitem",
      readOnly: readOnly || !settings.canEditRoot,
      apply: (expected, next) => applyBibliographyDocument("root", expected, next),
    });
  }

  const displayedTitle = activeProjection.blocks.some((b) => b.node.attrs?.kind === "title");
  const canAddTitle =
    titleMenuOpen && !displayedTitle && prepareLatexDocumentTitle(settings.source) !== null;
  const openTitleField = (field: "title" | "author" | "date") => {
    if (readOnly) return;
    const dialog = readTitleField(session.current().source, field);
    if (!dialog) {
      setNotice(
        gt`This title uses a custom structure. Edit its LaTeX to preserve the existing layout.`,
      );
      return;
    }
    setTitleDialog(dialog);
  };
  const addTitleBlock = () => {
    if (readOnly) return;
    const prepared = prepareLatexDocumentTitle(session.current().source);
    if (!prepared) {
      setNotice(
        gt`This title uses a custom structure. Edit its LaTeX to preserve the existing layout.`,
      );
      return;
    }
    if (commitHostEdit(prepared.edit)) {
      openTitleField("title");
    }
  };
  const saveTitleField = () => {
    if (readOnly || !titleDialog) return false;
    const edit = titleDialog.edit(session.current().source, titleDialog.value);
    if (!edit) {
      setNotice(
        gt`This title uses a custom structure. Edit its LaTeX to preserve the existing layout.`,
      );
      return false;
    }
    return edit.patches.length === 0 || commitHostEdit(edit);
  };

  const documentSettings =
    settingsSection !== null ? (
      <DocumentSettings
        onOpenChange={setSettingsOpen}
        source={settings.sourceSnapshot.rootSource ?? settings.sourceSnapshot.source}
        disabled={
          readOnly ||
          (settings.sourceSnapshot.rootSource != null &&
            settings.sourceSnapshot.rootSource !== settings.sourceSnapshot.source &&
            !settings.canEditRoot)
        }
        onOpenSource={() => {
          settingsSourceAfterCloseRef.current = true;
        }}
        onApply={(draft, original) => {
          const expected = session.current().source;
          const root = session.current().rootSource;
          const ownRoot = root == null || root === expected;
          const settingsSource = ownRoot ? expected : root;
          if (!settingsSource || settingsSource !== original || (!ownRoot && !settings.canEditRoot))
            return false;
          const next = updateLatexDocumentSettingsSource(settingsSource, draft);
          if (next === null) return false;
          const beforeEnd = latexPreambleEnd(settingsSource);
          const afterEnd = latexPreambleEnd(next);
          if (settingsSource.slice(beforeEnd) !== next.slice(afterEnd)) return false;
          const patch = latexOwnedSourcePatch(
            settingsSource,
            0,
            beforeEnd,
            next.slice(0, afterEnd),
          );
          const edit = { source: settingsSource, patches: patch ? [patch] : [] };
          return commitHostEdit(ownRoot ? edit : { source: expected, patches: [], root: edit });
        }}
      />
    ) : null;

  const documentItems = (
    <>
      <MenuSub onOpenChange={setTitleMenuOpen}>
        <MenuSubTrigger>
          <T>Title &amp; authors</T>
        </MenuSubTrigger>
        <MenuSubPopup className="w-max min-w-0" data-dock-command-scope="latex">
          {displayedTitle ? (
            <>
              <DockCommandItem disabled={readOnly} onClick={() => openTitleField("title")}>
                <T>Edit title</T>
              </DockCommandItem>
              <DockCommandItem disabled={readOnly} onClick={() => openTitleField("author")}>
                <T>Edit authors</T>
              </DockCommandItem>
              <DockCommandItem disabled={readOnly} onClick={() => openTitleField("date")}>
                <T>Edit date</T>
              </DockCommandItem>
            </>
          ) : (
            <DockCommandItem
              disabled={readOnly || !canAddTitle}
              title={canAddTitle ? undefined : gt`This title is controlled by its LaTeX source.`}
              onClick={addTitleBlock}
            >
              <T>Add a title</T>
            </DockCommandItem>
          )}
        </MenuSubPopup>
      </MenuSub>
      <MenuSeparator />
      <MenuSub
        open={settingsOpen}
        onOpenChange={(open) => {
          if (open) {
            setSettingsSection("page");
            setSettingsOpen(true);
          } else {
            setSettingsOpen(false);
          }
        }}
        onOpenChangeComplete={(open) => {
          if (open) return;
          setSettingsSection(null);
          if (settingsSourceAfterCloseRef.current) {
            settingsSourceAfterCloseRef.current = false;
            (settings.onOpenRoot ?? settings.onOpenSource)();
          }
        }}
      >
        <MenuSubTrigger disabled={readOnly}>
          <T>Document settings</T>
        </MenuSubTrigger>
        <MenuSubPopup
          className="w-96 max-w-[calc(100vw-2rem)]"
          aria-label={gt`Document settings`}
          data-dock-command-scope="latex"
          finalFocus={false}
        >
          {documentSettings}
        </MenuSubPopup>
      </MenuSub>
      <MenuSeparator />
      <DockCommandItem
        onClick={() => {
          setReferencesOpen(true);
          setReferencesRequest((n) => n + 1);
        }}
      >
        <T>References</T>
      </DockCommandItem>
      {readOnly ? null : (
        <DockCommandItem
          aria-keyshortcuts={menuShortcut("pdf.find")?.ariaKeyShortcuts}
          onClick={showFind}
        >
          <span>
            <T>Find & Replace</T>
          </span>
          <MenuShortcut aria-hidden="true" dir="ltr">
            {menuShortcut("pdf.find")?.display}
          </MenuShortcut>
        </DockCommandItem>
      )}
      {readerHost?.documentActions}
      <MenuSeparator />
      <DockCommandItem onClick={() => setShortcutsOpen(true)}>
        <T>Keyboard shortcuts</T>
      </DockCommandItem>
    </>
  );

  const localSourceLabel = readOnly ? gt`View LaTeX` : gt`Edit LaTeX`;
  const localSourceDisabled = !sourceDrawer && (!inkState.active || inkState.state !== "clean");
  const historyBar = (
    <>
      <DockButton
        label={messages(WRITING_COMMAND_LABELS.undo)}
        shortcut={scientMarkdownShortcut("undo")}
        icon={<WritingCommandIcon command="undo" />}
        disabled={readOnly || !inkState.canUndo}
        onClick={undo}
      />
      <DockButton
        label={messages(WRITING_COMMAND_LABELS.redo)}
        shortcut={scientMarkdownShortcut("redo")}
        icon={<WritingCommandIcon command="redo" />}
        disabled={readOnly || !inkState.canRedo}
        onClick={redo}
      />
      <DockDivider />
    </>
  );
  const historyOverflow = (
    <>
      <DockCommandItem disabled={readOnly || !inkState.canUndo} onClick={undo}>
        <WritingCommandIcon command="undo" /> {messages(WRITING_COMMAND_LABELS.undo)}
      </DockCommandItem>
      <DockCommandItem disabled={readOnly || !inkState.canRedo} onClick={redo}>
        <WritingCommandIcon command="redo" /> {messages(WRITING_COMMAND_LABELS.redo)}
      </DockCommandItem>
    </>
  );

  const contextTools = (
    <InkObjectTools
      {...tools}
      readOnly={readOnly || !!sourceDrawer}
      setActiveObjectPosition={setActiveObjectPosition}
    />
  );
  const location = (() => {
    if (inkState.math && !inkState.table) return gt`Equation`;
    if (activeObjectPosition)
      return activeObjectPosition.slice(0, 1).toUpperCase() + activeObjectPosition.slice(1);
    if (inkState.table)
      return gt`Table · row ${{ row: inkState.table.row + 1 }}, column ${{ column: inkState.table.column + 1 }}`;
    if (inkState.heading) {
      const style = headingStyles.find((candidate) => candidate.level === inkState.heading!.level);
      return style
        ? messages(style.label)
        : gt({ context: "where the caret is in the document" })`Heading`;
    }
    if (inkState.list === "bullet") return messages(WRITING_COMMAND_LABELS.bulletList);
    if (inkState.list === "ordered") return messages(WRITING_COMMAND_LABELS.numberedList);
    if (inkState.statement) {
      const name = inkState.statement.environment ?? inkState.statement.label;
      return name.slice(0, 1).toUpperCase() + name.slice(1);
    }
    if (inkState.listing) return gt`Code`;
    if (inkState.figure) return gt`Figure`;
    if (inkState.blockKind === "slide") return gt`Slide`;
    if (inkState.blockKind === "algorithm") return gt`Algorithm`;
    if (inkState.blockKind === "colorBox") return gt`Color box`;
    if (inkState.blockKind === "description") return gt`Description list`;
    if (inkState.blockKind === "examList") return gt`Exam list`;
    if (inkState.blockKind === "protected") return gt`Protected source`;
    if (inkState.title) return gt`Title`;
    return messages(WRITING_COMMAND_LABELS.text);
  })();

  const styles = inkState.styles.map((style) => {
    const command = style === "code" ? "inlineCode" : style === "strike" ? "strikethrough" : style;
    return messages(WRITING_COMMAND_LABELS[command]);
  });
  const footerPosition = [location, ...styles].join(" \u00b7 ");

  const searchBar = findOpen ? (
    <ScientFindBar controller={findController} snapshot={findSnapshot} />
  ) : null;

  const visualNotice = doc.failure ? (
    <InkVisualNotice message={gt`Visual could not refresh. The previous version is read-only.`}>
      <Button
        size="xs"
        variant="ghost"
        disabled={doc.failure.retrying}
        onClick={() => doc.setRefreshError({ id: settings.sourceSnapshot.id, retrying: true })}
      >
        <T>Retry Visual</T>
      </Button>
      <Button size="xs" variant="ghost" onClick={settings.onOpenSource}>
        <T>Open Source</T>
      </Button>
    </InkVisualNotice>
  ) : (settings.sourceError ?? notice) !== null ? (
    <InkVisualNotice message={settings.sourceError ?? notice}>
      <Button size="xs" variant="ghost" onClick={settings.onOpenSource}>
        <T>Open Source</T>
      </Button>
      {!settings.sourceError && (
        <Button size="icon-xs" variant="ghost" onClick={() => setNotice(null)}>
          <XIcon aria-hidden />
          <span className="sr-only">
            <T>Dismiss</T>
          </span>
        </Button>
      )}
    </InkVisualNotice>
  ) : documentLanguage.issues.length > 0 ? (
    <InkVisualNotice
      message={gt`${{
        issues: documentLanguage.issues.map((issue) => messages(issue)).join(" "),
      }} Compare with PDF for the resolved language and direction.`}
    >
      <Button size="xs" variant="ghost" onClick={settings.onOpenSource}>
        <T>Open Source</T>
      </Button>
    </InkVisualNotice>
  ) : null;

  const goToPage = (requested: number) => {
    const clamped = clampPdfPage(requested, pageCount);
    binding.current?.goToPage(clamped);
  };

  const authoringContext = {
    source: setupSource,
    preamble: setupSource,
    prepare: () => binding.current?.state() === "clean",
    reportError: setNotice,
    renameLabel: () => false,
  };

  const readerControls = (
    <>
      {recovery && (
        <RecoveryOffer
          recovery={recovery}
          currentSource={settings.source}
          applicable={
            recovery.source !== null &&
            canApplyRecovery(recovery, settings.source, {
              source: settings.source,
              singleFile: settings.singleFileDocument !== false,
            })
          }
          disabled={Boolean(settings.disabled || settings.projectIncomplete)}
          onApply={applyRecovery}
          onDiscard={discardRecovery}
          onRetry={journalOffer?.recovery === recovery ? retryJournalImport : undefined}
        />
      )}
      {mathPicker && !readOnly && (
        <SymbolPicker
          picker
          onOpen={() => {}}
          onDismiss={() => setMathPicker(false)}
          onReturnToMath={() => {
            setMathPicker(false);
            binding.current?.focus({ preventScroll: true });
          }}
          onInsert={(symbol) => {
            setMathPicker(false);
            if (
              !binding.current?.command({
                kind: "insertMath",
                notation: symbol.latex,
                display: false,
              })
            )
              setNotice(gt`This symbol is not yet supported in this engine.`);
            binding.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {referenceReturn && (
        <ScientTooltip content={gt`Back to reference`}>
          <button
            className="scient-reference-return"
            type="button"
            aria-label={gt`Back to reference`}
            onClick={referenceReturn.back}
          >
            <CornerUpLeft size={16} aria-hidden="true" />
          </button>
        </ScientTooltip>
      )}
      {(inkState.active || sourceDrawer) && (
        <ScientTooltip content={localSourceLabel}>
          <button
            type="button"
            className="scient-local-action"
            aria-label={localSourceLabel}
            aria-expanded={!!sourceDrawer}
            disabled={localSourceDisabled}
            onMouseDown={(event) => event.preventDefault()}
            ref={toggleRef}
            onClick={toggleSource}
          >
            <CodeXml size={16} aria-hidden="true" />
          </button>
        </ScientTooltip>
      )}
      <InkDraftIndicator drafts={drafts} />
      <InkReaderControls
        {...(readerHost ? {} : { contextControls: contextTools })}
        label={gt`Document`}
        ready
        position={livePage}
        pageCount={pageCount}
        pages={pageCount > 0}
        sidebarContents="outline"
        scale={zoom}
        sidebarOpen={navigationOpen}
        sidebarPane={workspaceRef}
        searchOpen={findOpen}
        onPage={goToPage}
        focusDocument={() => visualScroll.current?.focus({ preventScroll: true })}
        onZoom={changeZoom}
        onActualSize={() => changeZoom(1)}
        onFitWidth={fitWidth}
        onToggleSidebar={() => setNavigationOpen(!navigationOpen)}
        onToggleSearch={() => (findOpen ? closeFind() : showFind())}
        onShowSearch={() => setSearchFocus((request) => request + 1)}
        search={headerSearch}
        shortcutLabel={shortcutLabel}
      />
    </>
  );

  return (
    <LatexDocumentAuthoring value={authoringContext}>
      {Array.from(targets, ([index, target]) => {
        const image = session.figure(index);
        if (!image) return null;
        return createPortal(
          hasFigureWorkspace ? (
            renderFigure(image, session.graphicsPaths)
          ) : (
            <div
              className="scient-latex-figure-placeholder"
              role="img"
              aria-label={image.alt || image.path}
            >
              {image.alt || image.path}
            </div>
          ),
          target,
          String(index),
        );
      })}
      {Array.from(artworkTargets, ([key, target]) => {
        const [idxStr, panelId] = key.split(":");
        const art = idxStr && panelId ? session.artwork(Number(idxStr), panelId) : null;
        if (!art) return null;
        if (art.kind === "image")
          return createPortal(
            hasFigureWorkspace ? (
              renderFigure(art, session.graphicsPaths, target.hasAttribute("data-ink-title-image"))
            ) : (
              <div
                className="scient-latex-figure-placeholder"
                role="img"
                aria-label={art.alt || art.path}
              >
                {art.alt || art.path}
              </div>
            ),
            target,
            key,
          );
        return createPortal(
          <LocalArtworkContext.Provider value={artworkContext}>
            <LatexTikzArtwork
              source={art.code}
              preamble={setupSource}
              environmentId={settings.environmentId ?? null}
              cwd={settings.cwd ?? null}
              relativePath={settings.rootRelativePath ?? settings.relativePath ?? null}
            />
          </LocalArtworkContext.Provider>,
          target,
          key,
        );
      })}
      <VisualWorkspace
        service={{
          surfaces: {
            document: connectPaper,
            tools: surfaces.bind.tools,
            references: surfaces.bind.references,
            status: surfaces.bind.status,
          },
          stable: !!settings.stableOpening,
          covered: false,
          loading: false,
          onOpen: settings.onOpenSource,
          retry: () => binding.current?.syncLayout(),
          workspace: workspaceRef,
          ownerId,
          closeSearch: findOpen ? closeFind : undefined,
          editing,
          outline: navigationOpen
            ? {
                file: settings.relativePath?.split(/[\\/]/u).at(-1),
                items: inkState.outline.map((entry, id) => ({
                  id,
                  level: entry.level,
                  label: entry.label || gt`Untitled heading`,
                })),
                navigate: (id) => {
                  const target = inkState.outline[id];
                  if (target) binding.current?.goToBlock(target.block);
                },
              }
            : null,
          paper: {
            visualNotice: !!visualNotice,
            visualScroll,
            zoomFrame,
            paperStage,
            zoom,
            fit: zoomMode === "fit",
            inset: PDF_FIT_WIDTH_PADDING / 2,
            shownWidth,
            paperStyle,
            direction: documentLanguage.directionKnown ? documentLanguage.direction : "auto",
            language: !documentLanguage.resolved
              ? undefined
              : documentLanguage.main === "hebrew"
                ? "he"
                : documentLanguage.main === "english"
                  ? "en"
                  : undefined,
            indentAfterHeading: layout.indentAfterHeading,
            documentClass: layout.documentClass,
            titlePage: false,
            onDrop: handlePaperDrop,
          },
          references: referencesOpen,
        }}
      />
      <SessionSurfaces
        connections={surfaces}
        content={{
          tools: (
            <>
              {shortcutsOpen !== null && (
                <WritingShortcutsDialog
                  open={shortcutsOpen}
                  onOpenChange={setShortcutsOpen}
                  onLeave={returnToEditor}
                  environmentId={settings.environmentId}
                />
              )}
              <div
                ref={writingToolbar}
                className="scient-latex-writing-toolbar"
                onMouseDown={(event) => {
                  if (event.target instanceof Element && event.target.closest("button"))
                    event.preventDefault();
                }}
              >
                <DockOverflowRow
                  label={gt`Writing tools`}
                  fixed
                  compactLabels
                  commandScope="latex"
                  expanded={writingRowVisible}
                  onExpandedChange={setWritingRowVisible}
                  anchors={writingRowAnchors}
                  groups={[
                    {
                      id: "history",
                      priority: 30,
                      estimatedWidth: 102,
                      bar: historyBar,
                      overflowLabel: gt({ context: "toolbar group" })`History`,
                      overflow: historyOverflow,
                    },
                    {
                      id: "text",
                      priority: 100,
                      estimatedWidth: 62,
                      bar: writingTextTools,
                      overflowLabel: gt({ context: "toolbar group" })`Text`,
                      overflow: <TextMenuItems {...writingTextContents} />,
                    },
                    {
                      id: "insert",
                      priority: 20,
                      estimatedWidth: 48,
                      bar: writingInsertTools,
                      overflowLabel: gt({ context: "toolbar group" })`Insert`,
                      overflow: (
                        <LatexInsertMenuContent
                          actions={docInsertActions}
                          onInsertTable={insertTable}
                          unavailableReason={
                            readOnly
                              ? gt`This document is read-only.`
                              : mathActive
                                ? gt`Finish editing math to insert a document element.`
                                : undefined
                          }
                        />
                      ),
                    },
                    {
                      id: "math",
                      priority: 90,
                      estimatedWidth: 96,
                      bar: writingMathBar,
                      overflowLabel: gt({ context: "toolbar group" })`Math`,
                      overflow: writingMathItems,
                    },
                    {
                      id: "lists",
                      priority: 40,
                      estimatedWidth: 48,
                      bar: writingListTools,
                      overflowLabel: gt({ context: "toolbar group" })`Lists`,
                      overflow: listMenu,
                    },
                    {
                      id: "document",
                      priority: 10,
                      estimatedWidth: 44,
                      bar: (
                        <span className="inline-flex">
                          <DockMenu
                            commandScope="latex"
                            label={gt`Document`}
                            icon={<FileText className="size-4" />}
                          >
                            {documentItems}
                          </DockMenu>
                        </span>
                      ),
                      overflowLabel: gt({ context: "toolbar group" })`Document`,
                      overflow: documentItems,
                    },
                  ]}
                />
              </div>
              {readerHost ? searchBar : null}
              {bibliographyDialog && (
                <LatexBibliographyDialog
                  open={bibliographyDialog.open}
                  options={bibliographyOptions(setupSource)}
                  onClose={() => setBibliographyDialog({ open: false })}
                  onCancel={returnToEditor}
                  onInsert={(choice) => {
                    const opts = bibliographyOptions(setupSource);
                    runInkCommand({
                      kind: "insertBibliography",
                      mode: opts.biblatex
                        ? "biblatex"
                        : choice.mode === "manual"
                          ? "manual"
                          : "bib",
                      style: choice.style,
                      fileKey: choice.fileKey,
                      styled: opts.styled,
                    });
                  }}
                  onClosed={() => setBibliographyDialog(null)}
                />
              )}
              {titleDialog && (
                <Dialog
                  open
                  onOpenChange={(open) => {
                    if (!open) {
                      setTitleDialog(null);
                      binding.current?.focus({ preventScroll: true });
                    }
                  }}
                >
                  <DialogPopup className="max-w-md">
                    <DialogHeader>
                      <DialogTitle>
                        {titleDialog.field === "title"
                          ? gt`Edit title`
                          : titleDialog.field === "author"
                            ? gt`Edit authors`
                            : gt`Edit date`}
                      </DialogTitle>
                      <DialogDescription>
                        <T>Update the document front matter declaration.</T>
                      </DialogDescription>
                    </DialogHeader>
                    <DialogPanel>
                      <form
                        className="flex flex-col gap-3"
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (saveTitleField()) {
                            setTitleDialog(null);
                            binding.current?.focus({ preventScroll: true });
                          }
                        }}
                      >
                        <Input
                          data-document-title={titleDialog.field === "title" ? "" : undefined}
                          aria-label={
                            titleDialog.field === "title"
                              ? gt`Document title`
                              : titleDialog.field === "author"
                                ? gt`Document author`
                                : gt`Document date`
                          }
                          value={titleDialog.value}
                          onChange={(event) =>
                            setTitleDialog((current) =>
                              current ? { ...current, value: event.target.value } : null,
                            )
                          }
                          autoFocus
                        />
                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setTitleDialog(null);
                              binding.current?.focus({ preventScroll: true });
                            }}
                          >
                            <T>Cancel</T>
                          </Button>
                          <Button type="submit" size="sm">
                            <T>Apply</T>
                          </Button>
                        </div>
                      </form>
                    </DialogPanel>
                  </DialogPopup>
                </Dialog>
              )}
              {linkDialog && (
                <LatexLinkDialog
                  anchor={linkAnchor}
                  fallbackAnchor={writingToolbar}
                  open={linkDialog.open}
                  text={linkDialog.text}
                  onClose={(restoreFocus) => {
                    if (restoreFocus) binding.current?.focus({ preventScroll: true });
                    setLinkDialog((current) => current && { ...current, open: false });
                  }}
                  onInsert={(text, url) => {
                    runInkCommand({ kind: "insertLink", url, label: text });
                    setLinkDialog((current) => current && { ...current, open: false });
                  }}
                  onClosed={() => setLinkDialog(null)}
                />
              )}
              <DocumentReferenceDialog
                owner={settings}
                open={referenceOpen && !readOnly}
                onOpenChange={setReferenceOpen}
                mode={referenceMode}
                onCancel={returnToEditor}
                environmentId={settings.environmentId}
                cwd={settings.cwd}
                relativePath={settings.rootRelativePath ?? settings.relativePath}
                targets={
                  referenceOpen
                    ? session.labels().map((entry) => ({
                        key: entry.key,
                        title: [entry.kind[0]!.toUpperCase() + entry.kind.slice(1), entry.number]
                          .filter(Boolean)
                          .join(" "),
                        detail: entry.key,
                        command: entry.kind === "equation" ? ("eqref" as const) : ("ref" as const),
                      }))
                    : undefined
                }
                onInsert={(cmd, key) => {
                  if (cmd === "cite") runInkCommand({ kind: "insertCitation", key });
                  else
                    runInkCommand({
                      kind: "insertReference",
                      command: cmd === "eqref" ? "eqref" : cmd === "pageref" ? "pageref" : "ref",
                      key,
                    });
                }}
              />
              {settings.environmentId && settings.cwd ? (
                <LatexFigureInsertDialog
                  open={figureOpen && !readOnly}
                  onOpenChange={setFigureOpen}
                  environmentId={settings.environmentId}
                  cwd={settings.cwd}
                  relativePath={settings.rootRelativePath ?? ""}
                  onCancel={returnToEditor}
                  onInsert={(choice) => {
                    const widthFactor = choice.width > 1 ? choice.width / 100 : choice.width;
                    runInkCommand({
                      kind: "insertFigure",
                      path: choice.assetPath,
                      caption: choice.caption,
                      ...(choice.width ? { width: `${widthFactor}\\linewidth` } : {}),
                    });
                  }}
                />
              ) : null}
              {resultCaret !== null &&
              !readOnly &&
              settings.environmentId &&
              settings.cwd &&
              settings.rootRelativePath ? (
                <LatexResultPicker
                  environmentId={settings.environmentId}
                  cwd={settings.cwd}
                  rootPath={settings.rootRelativePath}
                  setup={readResultSetup}
                  canEditPreamble={settings.canEditRoot !== false}
                  prepareFiles={settings.prepareIncludedFiles ?? (() => Promise.resolve(true))}
                  caretKept={resultCaretKept}
                  insert={insertResult}
                  onClose={(outside) => {
                    setResultCaret(null);
                    returnToEditor(outside);
                  }}
                />
              ) : null}
            </>
          ),
          references:
            referencesOpen || referencesRequest > 0 || external ? (
              <DocumentReferencesPanel
                owner={settings}
                open={referencesOpen}
                request={{ sequence: referencesRequest }}
                onClose={() => {
                  setReferencesOpen(false);
                  binding.current?.focus({ preventScroll: true });
                }}
                documents={bibliographyDocuments}
                documentPersistence={settings.documentPersistence}
                rootRelativePath={settings.rootRelativePath ?? settings.relativePath ?? ""}
                environmentId={settings.environmentId}
                cwd={settings.cwd}
                disabled={readOnly}
                onSetup={() => setBibliographyDialog({ open: true })}
                onDraftChange={() => {}}
                onSaved={() => {}}
                loadDetails={referencesOpen || external}
                onCatalogChange={setCatalog}
                draftKey={settings.draftKey}
                fileCallbacks={settings.referenceFiles}
                canOpenFiles={!!settings.onOpenFileSource}
                onOpenSource={(id, path, offset) => {
                  if (id.startsWith("bib:")) settings.onOpenFileSource?.(path);
                  else if (id === "root") (settings.onOpenRoot ?? settings.onOpenSource)();
                  else if (offset !== undefined && settings.onOpenSourceAt)
                    settings.onOpenSourceAt(offset);
                  else settings.onOpenSource();
                }}
              />
            ) : null,
          status: (
            <>
              {sourceDrawer}
              {visualNotice}
              {readerHost ? null : searchBar}
              {readerHost ? (
                <DocumentFooter
                  label={gt`Document status`}
                  className="scient-latex-reader-footer"
                  position={footerPosition}
                  words={null}
                  leading={readerControls}
                >
                  {contextTools}
                </DocumentFooter>
              ) : (
                <footer className="scient-latex-reader-footer">
                  {readerControls}
                  <span className="scient-document-footer-position">{footerPosition}</span>
                </footer>
              )}
              <InkEditingStatus
                drafts={drafts}
                label={readOnly ? gt`Read-only` : footerPosition}
                hint={shortcutHint}
              />
            </>
          ),
        }}
      />
    </LatexDocumentAuthoring>
  );
}
