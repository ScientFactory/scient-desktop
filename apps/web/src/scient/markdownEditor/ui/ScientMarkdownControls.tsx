import { type ReactNode, useId, useRef, useState, useSyncExternalStore } from "react";
import { T, useGT, useMessages } from "gt-react";
import { FileText, Keyboard } from "lucide-react";
import { MathInputTools } from "~/scient/math/input/MathInputTools";
import { MenuSeparator, MenuShortcut } from "~/components/ui/menu";
import { WritingShortcutsDialog } from "../../keyboard/WritingShortcutsDialog";
import { WritingCommandIcon } from "../../writing/commandIcons";
import { TextMenu, TextMenuItems } from "../../writing/TextMenu";
import {
  DockCommandItem as MenuItem,
  DockDivider,
  type DockGroup,
  DockMenu,
  DockOverflowRow,
} from "../../writing/dockChrome";
import { WRITING_COMMAND_LABELS } from "../../writing/commandNames";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import { scientMarkdownShortcut } from "../shortcuts";
import {
  EMPTY_WIKI_LINK_CANDIDATES,
  EMPTY_WIKI_LINK_RECENT_PATHS,
  type ScientMarkdownWikiLinkCandidate,
} from "../wikiLinkPicker";
import { ScientFindBar } from "../../writing/ScientFindBar";
import { PanelTabNewWindowItem } from "../../multiWindow/PanelTabNewWindowItem";
import { CommandButton } from "./MarkdownCommandButton";
import { BlockActionsMenuItems, DocumentSettingsMenu } from "./MarkdownDocumentMenu";
import { InsertBlockMenu, InsertBlockMenuItems } from "./MarkdownInsertMenu";
import { createLinkEditorHandle, LinkEditorPopup, LinkEditorTrigger } from "./MarkdownLinkEditor";
import { ListsMenu, ListsMenuItems } from "./MarkdownListsMenu";
import { SelectionToolbar } from "./MarkdownSelectionToolbar";
import { LibraryCitationMenu, SlashMenu } from "./MarkdownSuggestionMenus";
import { markdownTextContents } from "./MarkdownTextMenu";
import { useCaretPopupAnchor, useFollowPopupTarget, usePopupTargetLost } from "./caretPopup";

const ignoreWikiLinkSelection = () => undefined;

/** The same Math menu as LaTeX, with what a Markdown file can hold. */
function MathMenuItems({ controller }: { readonly controller: ScientMarkdownEditorView }) {
  return (
    <>
      <MenuItem onClick={() => controller.mathInput.execute("math.inline")}>
        <T>Inline math</T>
      </MenuItem>
      <MenuItem onClick={() => controller.mathInput.execute("math.display")}>
        <T>Display math</T>
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => controller.mathInput.open()}>
        <T>Symbols &amp; structures</T>
      </MenuItem>
    </>
  );
}

export function ScientMarkdownControls({
  controller,
  expanded,
  onExpandedChange,
  wikiLinkCandidates = EMPTY_WIKI_LINK_CANDIDATES,
  recentWikiLinkPaths = EMPTY_WIKI_LINK_RECENT_PATHS,
  onWikiLinkSelected = ignoreWikiLinkSelection,
  documentActions,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly wikiLinkCandidates?: ReadonlyArray<ScientMarkdownWikiLinkCandidate>;
  readonly recentWikiLinkPaths?: ReadonlyArray<string>;
  readonly onWikiLinkSelected?: (path: string) => void;
  /** File-level actions, such as Export, listed after the editing actions in More actions. */
  readonly documentActions?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const active = new Set(snapshot.activeMarks);
  const undoShortcut = scientMarkdownShortcut("undo");
  const redoShortcut = scientMarkdownShortcut("redo");
  const [linkEditorHandle] = useState(createLinkEditorHandle);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const dockLinkEditorTriggerId = `scient-markdown-link-dock-${useId()}`;
  const openLinkEditor = () => linkEditorHandle.open(dockLinkEditorTriggerId);
  const selectionLinkEditorTriggerId = `scient-markdown-link-selection-${useId()}`;
  // The math palette opens below the Math button while the row shows it. Otherwise it, like the
  // link editor, opens at the caret and stays inside the document area.
  const [mathButton, setMathButton] = useState<HTMLSpanElement | null>(null);
  const [documentArea, setDocumentArea] = useState<HTMLElement | null>(null);
  const mathPaletteOpen = useSyncExternalStore(
    controller.mathInput.subscribe,
    () => controller.mathInput.getSnapshot().open,
    () => controller.mathInput.getSnapshot().open,
  );
  // The palette follows its text from open to close, under the Math button or at the caret.
  useFollowPopupTarget(controller, mathPaletteOpen);
  const mathPopupRef = useRef<HTMLDivElement | null>(null);
  const mathCaretAnchor = useCaretPopupAnchor(
    controller,
    documentArea,
    mathPaletteOpen && !mathButton,
    mathPopupRef,
  );
  const mathTargetLost = usePopupTargetLost(controller, mathPaletteOpen);
  const findDocumentArea = (element: HTMLSpanElement | null) => {
    const area = element
      ?.closest(".scient-markdown-rich-pane")
      ?.querySelector<HTMLElement>(".scient-markdown-document-shell");
    if (area) setDocumentArea(area);
  };

  // Overflow order: direction goes first, then insert, history (undo covers
  // it), lists, and style; core inline formatting is pinned. A table's tools
  // are in the footer, so entering a table never changes this row. Displaced groups keep every action in the
  // existing More-actions menu without adding another toolbar row.
  const dockGroups: readonly DockGroup[] = !snapshot.editable
    ? []
    : [
        {
          id: "history",
          priority: 30,
          estimatedWidth: 70,
          bar: (
            <>
              <CommandButton
                controller={controller}
                command="undo"
                label={messages(WRITING_COMMAND_LABELS.undo)}
                icon={<WritingCommandIcon command="undo" />}
                disabled={!snapshot.canUndo}
                shortcut="undo"
              />
              <CommandButton
                controller={controller}
                command="redo"
                label={messages(WRITING_COMMAND_LABELS.redo)}
                icon={<WritingCommandIcon command="redo" />}
                disabled={!snapshot.canRedo}
                shortcut="redo"
              />
              <DockDivider />
            </>
          ),
          overflowLabel: gt({ context: "undo and redo commands" })`History`,
          overflow: (
            <>
              <MenuItem
                aria-keyshortcuts={snapshot.canUndo ? undoShortcut.ariaKeyShortcuts : undefined}
                disabled={!snapshot.canUndo}
                onClick={() => controller.execute("undo")}
              >
                <WritingCommandIcon command="undo" />
                <span>{messages(WRITING_COMMAND_LABELS.undo)}</span>
                <MenuShortcut aria-hidden="true" dir="ltr">
                  {undoShortcut.display}
                </MenuShortcut>
              </MenuItem>
              <MenuItem
                aria-keyshortcuts={snapshot.canRedo ? redoShortcut.ariaKeyShortcuts : undefined}
                disabled={!snapshot.canRedo}
                onClick={() => controller.execute("redo")}
              >
                <WritingCommandIcon command="redo" />
                <span>{messages(WRITING_COMMAND_LABELS.redo)}</span>
                <MenuShortcut aria-hidden="true" dir="ltr">
                  {redoShortcut.display}
                </MenuShortcut>
              </MenuItem>
            </>
          ),
        },
        {
          id: "text",
          priority: 100,
          pinned: true,
          estimatedWidth: 62,
          bar: <TextMenu {...markdownTextContents(controller, snapshot, messages)} />,
          overflowLabel: messages(WRITING_COMMAND_LABELS.text),
          overflow: <TextMenuItems {...markdownTextContents(controller, snapshot, messages)} />,
        },
        {
          id: "insert",
          priority: 20,
          estimatedWidth: 48,
          bar: (
            <>
              <InsertBlockMenu controller={controller} openLinkEditor={openLinkEditor} />
              <DockDivider />
            </>
          ),
          overflowLabel: messages(WRITING_COMMAND_LABELS.insert),
          // The same searchable content as the bar's menu.
          overflow: (
            <InsertBlockMenuItems controller={controller} openLinkEditor={openLinkEditor} />
          ),
        },
        {
          id: "math",
          priority: 90,
          estimatedWidth: 60,
          bar: (
            <span ref={setMathButton} className="inline-flex">
              <DockMenu
                label={gt`Math`}
                // The word alone: "Math" says what it is.
                icon={<span className="text-[13px]">{gt`Math`}</span>}
                popupClassName="w-max [&_[role=menuitem]]:whitespace-nowrap"
              >
                <MathMenuItems controller={controller} />
              </DockMenu>
            </span>
          ),
          overflowLabel: gt`Math`,
          overflow: <MathMenuItems controller={controller} />,
        },
        {
          id: "lists",
          priority: 40,
          estimatedWidth: 48,
          bar: (
            <>
              <ListsMenu controller={controller} snapshot={snapshot} />
              <DockDivider />
            </>
          ),
          overflowLabel: gt`Lists`,
          overflow: <ListsMenuItems controller={controller} snapshot={snapshot} />,
        },
      ];

  return (
    <>
      <DockOverflowRow
        label={gt`Document actions`}
        overflowButtonLabel={gt({ context: "menu of actions on the document" })`Document`}
        overflowPosition="after-groups"
        overflowButtonIcon={<FileText className="size-4" />}
        expanded={expanded}
        onExpandedChange={onExpandedChange}
        anchors={
          snapshot.editable ? (
            <>
              {/* What Insert's Link and Cmd+K open the link editor through, with or without
                  selected text. */}
              <LinkEditorTrigger
                controller={controller}
                handle={linkEditorHandle}
                openRequest={snapshot.linkEditRequest}
                shortcut={scientMarkdownShortcut("link")}
                triggerId={dockLinkEditorTriggerId}
                anchorOnly
              />
              <span ref={findDocumentArea} className="inline-block h-7 w-0" aria-hidden="true" />
            </>
          ) : undefined
        }
        groups={dockGroups}
        overflowItems={
          <>
            <BlockActionsMenuItems controller={controller} snapshot={snapshot} />
            <MenuSeparator />
            <DocumentSettingsMenu controller={controller} snapshot={snapshot} />
            {documentActions ? (
              <>
                <MenuSeparator />
                {documentActions}
              </>
            ) : null}
            <MenuSeparator />
            {/* The same list of writing shortcuts the LaTeX editor opens. */}
            <MenuItem onClick={() => setShortcutsOpen(true)}>
              <Keyboard />
              <span>
                <T>Keyboard shortcuts</T>
              </span>
            </MenuItem>
            <PanelTabNewWindowItem separated />
          </>
        }
      />
      {shortcutsOpen ? (
        <WritingShortcutsDialog open onOpenChange={setShortcutsOpen} initialScope="markdown" />
      ) : null}

      {snapshot.findOpen ? <ScientFindBar controller={controller} snapshot={snapshot} /> : null}

      <SelectionToolbar
        controller={controller}
        linkEditorHandle={linkEditorHandle}
        linkEditorTriggerId={selectionLinkEditorTriggerId}
        snapshot={snapshot}
        wikiLinkCandidates={wikiLinkCandidates}
        recentWikiLinkPaths={recentWikiLinkPaths}
        onWikiLinkSelected={onWikiLinkSelected}
      />

      <LinkEditorPopup
        active={active.has("link")}
        controller={controller}
        handle={linkEditorHandle}
        documentArea={documentArea}
      />
      {snapshot.editable ? (
        <MathInputTools
          controller={controller.mathInput}
          anchor={mathButton ?? mathCaretAnchor}
          popupRef={mathPopupRef}
          atCaret={!mathButton}
          boundary={mathButton ? undefined : (documentArea ?? undefined)}
          targetLost={mathTargetLost}
        />
      ) : null}

      {snapshot.editable && snapshot.citationItems.length > 0 ? (
        <LibraryCitationMenu controller={controller} snapshot={snapshot} />
      ) : null}

      {snapshot.editable && snapshot.slashQuery !== null ? (
        <SlashMenu
          controller={controller}
          query={snapshot.slashQuery}
          activeIndex={snapshot.slashActiveIndex}
        />
      ) : null}
    </>
  );
}
