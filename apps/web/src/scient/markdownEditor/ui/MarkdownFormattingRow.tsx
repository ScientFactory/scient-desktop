import { T, useGT, useMessages } from "gt-react";
import { FileText, Keyboard } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { MenuSeparator, MenuShortcut } from "~/components/ui/menu";
import { WritingShortcutsDialog } from "../../keyboard/WritingShortcutsDialog";
import { PanelTabNewWindowItem } from "../../multiWindow/PanelTabNewWindowItem";
import { WritingCommandIcon } from "../../writing/commandIcons";
import { WRITING_COMMAND_LABELS } from "../../writing/commandNames";
import {
  DockCommandItem as MenuItem,
  DockDivider,
  type DockGroup,
  DockMenu,
  DockOverflowRow,
} from "../../writing/dockChrome";
import { TextMenu, TextMenuItems } from "../../writing/TextMenu";
import type { ScientMarkdownEditorSnapshot, ScientMarkdownEditorView } from "../prosemirror/view";
import { scientMarkdownShortcut } from "../shortcuts";
import { CommandButton } from "./MarkdownCommandButton";
import { BlockActionsMenuItems, DocumentSettingsMenu } from "./MarkdownDocumentMenu";
import { InsertBlockMenu, InsertBlockMenuItems } from "./MarkdownInsertMenu";
import { type LinkEditorHandle, LinkEditorTrigger } from "./MarkdownLinkEditor";
import { ListsMenu, ListsMenuItems } from "./MarkdownListsMenu";
import { markdownTextContents } from "./MarkdownTextMenu";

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

/**
 * The row of commands above the document. It takes the few values its buttons show, not the
 * editor's whole state, so typing leaves the row and its closed menus alone.
 */
export function MarkdownFormattingRow({
  controller,
  expanded,
  onExpandedChange,
  documentActions,
  editable,
  canUndo,
  canRedo,
  inTable,
  listKind,
  linkEditorHandle,
  linkEditRequest,
  onMathButton,
  onDocumentArea,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly documentActions: ReactNode;
  readonly linkEditorHandle: LinkEditorHandle;
  /** The Math button while the row shows it, for the palette it opens. */
  readonly onMathButton: (button: HTMLSpanElement | null) => void;
  /** The scrolling document area below the row, for the popups that stay inside it. */
  readonly onDocumentArea: (area: HTMLElement) => void;
} & Pick<
  ScientMarkdownEditorSnapshot,
  "editable" | "canUndo" | "canRedo" | "inTable" | "listKind" | "linkEditRequest"
>) {
  const gt = useGT();
  const messages = useMessages();
  const undoShortcut = scientMarkdownShortcut("undo");
  const redoShortcut = scientMarkdownShortcut("redo");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const linkEditorTriggerId = `scient-markdown-link-dock-${useId()}`;
  const openLinkEditor = () => linkEditorHandle.open(linkEditorTriggerId);
  const findDocumentArea = (element: HTMLSpanElement | null) => {
    const area = element
      ?.closest(".scient-markdown-rich-pane")
      ?.querySelector<HTMLElement>(".scient-markdown-document-shell");
    if (area) onDocumentArea(area);
  };

  // Overflow order: direction goes first, then insert, history (undo covers
  // it), lists, and style; core inline formatting is pinned. A table's tools
  // are in the footer, so entering a table never changes this row. Displaced groups keep every action in the
  // existing More-actions menu without adding another toolbar row.
  const dockGroups: readonly DockGroup[] = !editable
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
                disabled={!canUndo}
                shortcut="undo"
              />
              <CommandButton
                controller={controller}
                command="redo"
                label={messages(WRITING_COMMAND_LABELS.redo)}
                icon={<WritingCommandIcon command="redo" />}
                disabled={!canRedo}
                shortcut="redo"
              />
              <DockDivider />
            </>
          ),
          overflowLabel: gt({ context: "undo and redo commands" })`History`,
          overflow: (
            <>
              <MenuItem
                aria-keyshortcuts={canUndo ? undoShortcut.ariaKeyShortcuts : undefined}
                disabled={!canUndo}
                onClick={() => controller.execute("undo")}
              >
                <WritingCommandIcon command="undo" />
                <span>{messages(WRITING_COMMAND_LABELS.undo)}</span>
                <MenuShortcut aria-hidden="true" dir="ltr">
                  {undoShortcut.display}
                </MenuShortcut>
              </MenuItem>
              <MenuItem
                aria-keyshortcuts={canRedo ? redoShortcut.ariaKeyShortcuts : undefined}
                disabled={!canRedo}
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
          bar: <TextMenu {...markdownTextContents(controller, inTable, messages)} />,
          overflowLabel: messages(WRITING_COMMAND_LABELS.text),
          overflow: <TextMenuItems {...markdownTextContents(controller, inTable, messages)} />,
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
            <span ref={onMathButton} className="inline-flex">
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
              <ListsMenu controller={controller} kind={listKind} />
              <DockDivider />
            </>
          ),
          overflowLabel: gt`Lists`,
          overflow: <ListsMenuItems controller={controller} />,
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
          editable ? (
            <>
              {/* What Insert's Link and Cmd+K open the link editor through, with or without
                  selected text. */}
              <LinkEditorTrigger
                controller={controller}
                handle={linkEditorHandle}
                openRequest={linkEditRequest}
                shortcut={scientMarkdownShortcut("link")}
                triggerId={linkEditorTriggerId}
                anchorOnly
              />
              <span ref={findDocumentArea} className="inline-block h-7 w-0" aria-hidden="true" />
            </>
          ) : undefined
        }
        groups={dockGroups}
        overflowItems={
          <>
            <BlockActionsMenuItems controller={controller} />
            <MenuSeparator />
            <DocumentSettingsMenu controller={controller} />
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
    </>
  );
}
