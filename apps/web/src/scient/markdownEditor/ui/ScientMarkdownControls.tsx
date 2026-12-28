import { useEffectEvent } from "react";

import { msg, T, useGT, useMessages, type Msg } from "gt-react";

import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightLeft,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpToLine,
  BetweenHorizontalEnd,
  BetweenVerticalEnd,
  Brackets,
  ChartColumn,
  Columns3,
  Copy,
  CornerDownLeft,
  Eraser,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Image as ImageIcon,
  Keyboard,
  List,
  ListOrdered,
  ListTodo,
  ListTree,
  Merge,
  Minus,
  NotebookText,
  PanelTop,
  Rows3,
  Search,
  Sigma,
  Split,
  SquareCode,
  Table as TableIcon,
  Trash2,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  Fragment,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type RefObject,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { Button } from "~/components/ui/button";
import { MathInputTools } from "~/scient/math/input/MathInputTools";
import { Input } from "~/components/ui/input";
import {
  MenuRadioGroup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";
import {
  Popover,
  PopoverCreateHandle,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import type { MessageResolver } from "~/i18n/messages";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { WritingShortcutsDialog } from "../../keyboard/WritingShortcutsDialog";
import { WritingCommandIcon } from "../../writing/commandIcons";
import { WritingDirectionIcon } from "../../writing/WritingDirectionIcon";
import {
  InsertMenu,
  InsertMenuContent,
  type InsertMenuAction,
  type InsertMenuLayout,
} from "../../writing/InsertMenu";
import { FontControls } from "../../writing/FontControls";
import { TextMenu, TextMenuItems } from "../../writing/TextMenu";
import { MarkdownDocumentSettings } from "./MarkdownDocumentSettings";
import { DockCommandCheckboxItem } from "../../writing/dockChrome";
import { WRITING_COMMAND_LABELS, type WritingCommandId } from "../../writing/commandNames";

import {
  filterScientMarkdownSlashCommands,
  type ScientMarkdownCommand,
} from "../prosemirror/commands";
import type { ScientMarkdownBlockAction } from "../prosemirror/blocks";
import type { ScientMarkdownEditorSnapshot, ScientMarkdownEditorView } from "../prosemirror/view";
import {
  scientMarkdownShortcut,
  type ScientMarkdownShortcutId,
  type ScientMarkdownShortcutPresentation,
} from "../shortcuts";
import {
  EMPTY_WIKI_LINK_CANDIDATES,
  EMPTY_WIKI_LINK_RECENT_PATHS,
  type ScientMarkdownWikiLinkCandidate,
} from "../wikiLinkPicker";
import {
  DockButton,
  DockDivider,
  DockMenu,
  DockTooltipContent,
  DockCommandItem as MenuItem,
  DockCommandRadioItem as MenuRadioItem,
  DockOverflowRow,
  MenuRow,
  dockButtonClass,
  type DockGroup,
} from "../../writing/dockChrome";
import { ScientFindBar } from "../../writing/ScientFindBar";
import { PanelTabNewWindowItem } from "../../multiWindow/PanelTabNewWindowItem";
import { useSelectionOverlayHost } from "./selectionOverlayHost";
import { ScientWikiLinkPicker } from "./ScientWikiLinkPicker";

const ignoreWikiLinkSelection = () => undefined;

const createLinkEditorHandle = () => PopoverCreateHandle();
type LinkEditorHandle = ReturnType<typeof createLinkEditorHandle>;

const MENU_ICON_CLASS = "size-4 text-muted-foreground";

/** One icon per command, shared by the dock menus and the slash menu. */
function commandIcon(command: ScientMarkdownCommand): ReactNode {
  const className = MENU_ICON_CLASS;
  switch (command) {
    case "bold":
      return <WritingCommandIcon command="bold" className={className} />;
    case "italic":
      return <WritingCommandIcon command="italic" className={className} />;
    case "inline-code":
      return <WritingCommandIcon command="inlineCode" className={className} />;
    case "strike":
      return <WritingCommandIcon command="strikethrough" className={className} />;
    case "paragraph":
      return <WritingCommandIcon command="text" className={className} />;
    case "heading-1":
      return <Heading1 className={className} />;
    case "heading-2":
      return <Heading2 className={className} />;
    case "heading-3":
      return <Heading3 className={className} />;
    case "heading-4":
      return <Heading4 className={className} />;
    case "heading-5":
      return <Heading5 className={className} />;
    case "heading-6":
      return <Heading6 className={className} />;
    case "bullet-list":
      return <WritingCommandIcon command="bulletList" className={className} />;
    case "ordered-list":
      return <WritingCommandIcon command="numberedList" className={className} />;
    case "task-list":
      return <ListTodo className={className} />;
    case "list-none":
      return <WritingCommandIcon command="noList" className={className} />;
    case "blockquote":
      return <WritingCommandIcon command="quote" className={className} />;
    case "code-block":
      return <SquareCode className={className} />;
    case "display-math":
      return <Sigma className={className} />;
    case "footnote":
      return <NotebookText className={className} />;
    case "table":
      return (
        <span className="text-muted-foreground">
          <TableIcon className="size-4" />
        </span>
      );
    case "image":
      return <ImageIcon className={className} />;
    case "result":
      return <ChartColumn className={className} />;
    case "wiki-link":
      return <Brackets className={className} />;
    case "horizontal-rule":
      return <Minus className={className} />;
    case "hard-break":
      return <CornerDownLeft className={className} />;
    case "direction-auto":
      return <ArrowRightLeft className={className} />;
    case "direction-ltr":
      return <WritingDirectionIcon direction="ltr" />;
    case "direction-rtl":
      return <WritingDirectionIcon direction="rtl" />;
    default:
      return <FileText className={className} />;
  }
}

function CommandButton(props: {
  readonly active?: boolean;
  readonly command: ScientMarkdownCommand;
  readonly controller: ScientMarkdownEditorView;
  readonly label: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
  readonly preserveIconWeight?: boolean;
  readonly shortcut?: ScientMarkdownShortcutId;
}) {
  return (
    <DockButton
      label={props.label}
      icon={props.icon}
      active={props.active}
      disabled={props.disabled}
      preserveIconWeight={props.preserveIconWeight}
      shortcut={props.shortcut ? scientMarkdownShortcut(props.shortcut) : undefined}
      onClick={() => props.controller.execute(props.command)}
    />
  );
}

const STYLE_ITEMS: ReadonlyArray<{
  readonly command: ScientMarkdownCommand;
  readonly label: string;
  readonly shortcut?: ScientMarkdownShortcutId;
}> = [
  { command: "paragraph", label: msg("Paragraph"), shortcut: "paragraph" },
  { command: "heading-1", label: msg("Heading 1"), shortcut: "heading1" },
  { command: "heading-2", label: msg("Heading 2"), shortcut: "heading2" },
  { command: "heading-3", label: msg("Heading 3"), shortcut: "heading3" },
  { command: "heading-4", label: msg("Heading 4"), shortcut: "heading4" },
  { command: "heading-5", label: msg("Heading 5"), shortcut: "heading5" },
  { command: "heading-6", label: msg("Heading 6"), shortcut: "heading6" },
  { command: "blockquote", label: WRITING_COMMAND_LABELS.quote },
];

function styleMenuValue(snapshot: ScientMarkdownEditorSnapshot): string {
  switch (snapshot.blockType) {
    case "heading":
      return snapshot.headingLevel !== null ? `heading-${snapshot.headingLevel}` : "";
    case "blockquote":
      return "blockquote";
    case "paragraph":
    case "list_item":
      return "paragraph";
    default:
      return "";
  }
}

function StyleMenuItems({
  controller,
  snapshot,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  const messages = useMessages();
  return (
    <MenuRadioGroup value={styleMenuValue(snapshot)}>
      {STYLE_ITEMS.map((item) => {
        const shortcut = item.shortcut ? scientMarkdownShortcut(item.shortcut) : undefined;
        return (
          <Fragment key={item.command}>
            {/* A thin line between body text, the headings and the quote. */}
            {item.command === "heading-1" || item.command === "blockquote" ? (
              <MenuSeparator />
            ) : null}
            <MenuRadioItem
              value={item.command}
              // A table cell holds plain text: no headings and no quote.
              disabled={snapshot.inTable && item.command !== "paragraph"}
              aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
              onClick={() => controller.execute(item.command)}
            >
              <MenuRow
                icon={commandIcon(item.command)}
                label={messages(item.label)}
                shortcut={shortcut}
              />
            </MenuRadioItem>
          </Fragment>
        );
      })}
      {snapshot.inTable ? (
        <p className="scient-menu-note">
          <T>A table cell holds text only.</T>
        </p>
      ) : null}
    </MenuRadioGroup>
  );
}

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

// Same order as LaTeX Visual. Subscript, superscript and small caps are read and kept, but stay
// out of the menu (only styles everyone uses daily); their commands are remappable keys.
const FORMATTING_ITEMS: ReadonlyArray<{
  command: ScientMarkdownCommand;
  name: WritingCommandId;
  mark: string;
  shortcut: ScientMarkdownShortcutId;
}> = [
  { command: "bold", name: "bold", mark: "strong", shortcut: "bold" },
  { command: "italic", name: "italic", mark: "em", shortcut: "italic" },
  { command: "underline", name: "underline", mark: "underline", shortcut: "underline" },
  { command: "strike", name: "strikethrough", mark: "strike", shortcut: "strike" },
  { command: "inline-code", name: "inlineCode", mark: "code", shortcut: "inlineCode" },
];

function FormattingMenuItems({
  controller,
  snapshot,
}: {
  controller: ScientMarkdownEditorView;
  snapshot: ScientMarkdownEditorSnapshot;
}) {
  const messages = useMessages();
  const active = new Set(snapshot.activeMarks);
  return (
    <>
      {FORMATTING_ITEMS.map((item) => {
        const shortcut = scientMarkdownShortcut(item.shortcut);
        return (
          <DockCommandCheckboxItem
            key={item.command}
            keepOpen
            restoreFocus={() => controller.focus()}
            checked={active.has(item.mark)}
            aria-keyshortcuts={shortcut.ariaKeyShortcuts}
            data-shortcut-command={`markdown.${item.shortcut}`}
            onClick={() => controller.applyMenuCommand(item.command)}
          >
            <MenuRow
              icon={<WritingCommandIcon command={item.name} className={MENU_ICON_CLASS} />}
              label={messages(WRITING_COMMAND_LABELS[item.name])}
              shortcut={shortcut}
            />
          </DockCommandCheckboxItem>
        );
      })}
      <MenuSeparator />
      <MenuItem
        keepOpen
        restoreFocus={() => controller.focus()}
        onClick={() => controller.applyMenuCommand("clear-formatting")}
        aria-keyshortcuts={scientMarkdownShortcut("clearFormatting").ariaKeyShortcuts}
        data-shortcut-command="markdown.clearFormatting"
      >
        <MenuRow
          icon={<WritingCommandIcon command="clearFormatting" className={MENU_ICON_CLASS} />}
          label={messages(WRITING_COMMAND_LABELS.clearFormatting)}
          shortcut={scientMarkdownShortcut("clearFormatting")}
        />
      </MenuItem>
    </>
  );
}

/** The shared Font / Size panel wired to the Markdown editor; used by the Text menu and the selection toolbar. */
function MarkdownFontControls({
  controller,
  snapshot,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  return (
    <FontControls
      family={snapshot.fontFamily}
      size={snapshot.fontSize}
      familyMixed={snapshot.fontFamilyMixed}
      sizeMixed={snapshot.fontSizeMixed}
      disabled={!snapshot.editable}
      onFamily={(family) => controller.applyMenuCommand(`font-family-${family ?? "default"}`)}
      onSize={(size) =>
        controller.applyMenuCommand(size === null ? "font-size-default" : `font-size-${size}`)
      }
      onStep={(steps) => controller.stepFontSize(steps)}
    />
  );
}

/** Selection toolbar button showing the current size; opens the same panel as Text > Font / Size. */
function FontSizeButton({
  controller,
  snapshot,
  onOpenChange,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange(next);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the toolbar freeze if the button unmounts while its panel is open
  useEffect(() => () => onOpenChange(false), [onOpenChange]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className={cn(dockButtonClass(false), "px-2 text-xs tabular-nums")}
            aria-label={gt`Font and size`}
          >
            {snapshot.fontSize ?? gt({ context: "sample letters on the font button" })`Aa`}
          </button>
        }
      />
      <PopoverPopup side="bottom" padding="none" data-keybinding-capture="">
        <MarkdownFontControls controller={controller} snapshot={snapshot} />
      </PopoverPopup>
    </Popover>
  );
}

function markdownTextContents(
  controller: ScientMarkdownEditorView,
  snapshot: ScientMarkdownEditorSnapshot,
  resolve: MessageResolver,
) {
  return {
    paragraphStyle: <StyleMenuItems controller={controller} snapshot={snapshot} />,
    formatting: <FormattingMenuItems controller={controller} snapshot={snapshot} />,
    formattingScope: "markdown" as const,
    font: <MarkdownFontControls controller={controller} snapshot={snapshot} />,
    direction: <DirectionMenuItems controller={controller} snapshot={snapshot} />,
    directionLabel: snapshot.inTable
      ? resolve(msg("Table direction"))
      : resolve(msg({ context: "text direction menu" })`Direction`),
  };
}

/** The list menu's button label: "List: Numbered". */
function listMenuLabel(
  kind: ScientMarkdownEditorSnapshot["listKind"],
  resolve: MessageResolver,
): string {
  switch (kind) {
    case "ordered":
      return resolve(msg("List: Numbered"));
    case "task":
      return resolve(msg("List: Task"));
    case "bullet":
      return resolve(msg("List: Bullet"));
    default:
      return resolve(msg("List: None"));
  }
}

function listMenuValue(kind: ScientMarkdownEditorSnapshot["listKind"]): ScientMarkdownCommand {
  switch (kind) {
    case "ordered":
      return "ordered-list";
    case "task":
      return "task-list";
    case "bullet":
      return "bullet-list";
    default:
      return "list-none";
  }
}

function listTriggerIcon(kind: ScientMarkdownEditorSnapshot["listKind"]): ReactNode {
  switch (kind) {
    case "ordered":
      return <ListOrdered className="size-4" />;
    case "task":
      return <ListTodo className="size-4" />;
    default:
      return <List className="size-4" />;
  }
}

const LIST_ITEMS: ReadonlyArray<{
  readonly command: ScientMarkdownCommand;
  readonly label: string;
  readonly shortcut: ScientMarkdownShortcutId;
}> = [
  { command: "bullet-list", label: WRITING_COMMAND_LABELS.bulletList, shortcut: "bulletList" },
  { command: "ordered-list", label: WRITING_COMMAND_LABELS.numberedList, shortcut: "orderedList" },
  { command: "task-list", label: msg("Task list"), shortcut: "taskList" },
];

function ListsMenuItems({
  controller,
  snapshot,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  const messages = useMessages();
  return (
    <MenuRadioGroup value={listMenuValue(snapshot.listKind)}>
      {LIST_ITEMS.map((item) => {
        const shortcut = scientMarkdownShortcut(item.shortcut);
        return (
          <MenuRadioItem
            key={item.command}
            value={item.command}
            disabled={snapshot.inTable}
            aria-keyshortcuts={shortcut.ariaKeyShortcuts}
            onClick={() => controller.execute(item.command)}
          >
            <MenuRow
              icon={commandIcon(item.command)}
              label={messages(item.label)}
              shortcut={shortcut}
            />
          </MenuRadioItem>
        );
      })}
      <MenuSeparator />
      <MenuRadioItem value="list-none" onClick={() => controller.execute("list-none")}>
        <MenuRow icon={commandIcon("list-none")} label={messages(WRITING_COMMAND_LABELS.noList)} />
      </MenuRadioItem>
      {snapshot.inTable ? (
        <p className="scient-menu-note">
          <T>A table cell holds text only.</T>
        </p>
      ) : null}
    </MenuRadioGroup>
  );
}

function ListsMenu({
  controller,
  snapshot,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  const messages = useMessages();
  return (
    <DockMenu
      label={listMenuLabel(snapshot.listKind, messages)}
      icon={listTriggerIcon(snapshot.listKind)}
      popupClassName="w-48"
    >
      <ListsMenuItems controller={controller} snapshot={snapshot} />
    </DockMenu>
  );
}

const INSERT_ITEMS: ReadonlyArray<{
  readonly command: ScientMarkdownCommand;
  readonly label: string;
}> = [
  { command: "code-block", label: msg("Code block") },
  { command: "footnote", label: msg("Footnote") },
  { command: "image", label: msg("Image") },
  { command: "result", label: msg("Result") },
  { command: "wiki-link", label: msg("Wiki link ([[note]])") },
  { command: "horizontal-rule", label: msg("Divider line") },
];

/** Markdown's actions for the shared Insert menu: only what a Markdown file can hold. */
function markdownInsertActions(
  controller: ScientMarkdownEditorView,
  openLinkEditor: () => void,
  resolve: MessageResolver,
): readonly InsertMenuAction[] {
  return [
    {
      id: "link",
      label: resolve(WRITING_COMMAND_LABELS.link),
      icon: <WritingCommandIcon command="link" className="size-4 text-muted-foreground" />,
      shortcut: scientMarkdownShortcut("link"),
      run: openLinkEditor,
    },
    ...INSERT_ITEMS.filter((item) => item.command !== "result" || controller.canInsertResults).map(
      (item) => ({
        id: item.command,
        label: resolve(item.label),
        icon: commandIcon(item.command),
        run: () => {
          controller.execute(item.command);
        },
      }),
    ),
    {
      id: "hard-break",
      label: resolve(msg("Line break")),
      icon: commandIcon("hard-break"),
      shortcut: scientMarkdownShortcut("hardBreak"),
      run: () => {
        controller.execute("hard-break");
      },
    },
  ];
}

/** Shared content, reference and break groups, without an overflow submenu. */
const markdownInsertLayout: InsertMenuLayout = (item, table) => (
  <>
    {item("image")}
    {item("result")}
    {table}
    {item("code-block")}
    <MenuSeparator />
    <MenuSub>
      <MenuSubTrigger>
        <T>References</T>
      </MenuSubTrigger>
      <MenuSubPopup className="w-max min-w-40">
        {item("link")}
        {item("wiki-link")}
        <MenuSeparator />
        {item("footnote")}
      </MenuSubPopup>
    </MenuSub>
    <MenuSeparator />
    {item("horizontal-rule")}
    {item("hard-break")}
  </>
);

function InsertBlockMenu({
  controller,
  openLinkEditor,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly openLinkEditor: () => void;
}) {
  const messages = useMessages();
  return (
    <InsertMenu
      actions={markdownInsertActions(controller, openLinkEditor, messages)}
      layout={markdownInsertLayout}
      onInsertTable={(rows, columns) => {
        controller.insertTable({ rows, columns });
      }}
      onReturnFocus={() => controller.view?.focus()}
    />
  );
}

const DIRECTION_ITEMS: ReadonlyArray<{
  readonly command: ScientMarkdownCommand;
  readonly label: string | Msg;
  readonly accessibleLabel: string | Msg;
}> = [
  {
    command: "direction-auto",
    label: msg({ context: "text direction" })`Auto`,
    accessibleLabel: msg({ context: "text direction" })`Auto`,
  },
  { command: "direction-ltr", label: "LTR", accessibleLabel: msg("Left-to-right") },
  { command: "direction-rtl", label: "RTL", accessibleLabel: msg("Right-to-left") },
];

function DirectionMenuItems({
  controller,
  snapshot,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  const gt = useGT();
  const messages = useMessages();
  const value =
    snapshot.textDirection === null ? "direction-auto" : `direction-${snapshot.textDirection}`;
  return (
    <MenuRadioGroup value={value}>
      {DIRECTION_ITEMS.map((item) => (
        <MenuRadioItem
          key={item.command}
          value={item.command}
          aria-label={
            snapshot.inTable && item.command === "direction-auto"
              ? gt`Auto (detect from table)`
              : messages(item.accessibleLabel)
          }
          onClick={() => controller.execute(item.command)}
        >
          <MenuRow
            icon={commandIcon(item.command)}
            label={
              snapshot.inTable && item.command === "direction-auto"
                ? gt`Auto (detect from table)`
                : messages(item.label)
            }
          />
        </MenuRadioItem>
      ))}
    </MenuRadioGroup>
  );
}

/** The surface's permanent overflow-menu items: outline, find, block actions. */
function BlockActionsMenuItems({
  controller,
  snapshot,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  const gt = useGT();
  const findShortcut = scientMarkdownShortcut("find");
  const moveUpShortcut = scientMarkdownShortcut("moveBlockUp");
  const moveDownShortcut = scientMarkdownShortcut("moveBlockDown");
  const duplicateShortcut = scientMarkdownShortcut("duplicateBlock");
  const blockAction = (action: ScientMarkdownBlockAction) => () => {
    controller.executeBlock(action);
  };

  return (
    <>
      {snapshot.outlineItems.length === 0 ? (
        <MenuItem disabled>
          <ListTree />
          <span>
            <T>Document outline</T>
          </span>
        </MenuItem>
      ) : (
        <MenuSub>
          <MenuSubTrigger>
            <ListTree />
            <span>
              <T>Document outline</T>
            </span>
          </MenuSubTrigger>
          <MenuSubPopup className="w-60" data-keybinding-capture="">
            {snapshot.outlineItems.map((item, index) => (
              <MenuItem
                key={`${item.position}-${item.level}-${item.text}`}
                inset={item.level === 1}
                variant={index === snapshot.outlineActiveIndex ? "selected" : "default"}
                onClick={() => controller.navigateToOutline(item.position)}
              >
                <span
                  className={cn(
                    "truncate",
                    item.level === 2 && "ps-5",
                    item.level >= 3 && "ps-7 text-[13px]",
                    index === snapshot.outlineActiveIndex && "font-medium",
                  )}
                >
                  {item.text || gt`Untitled heading`}
                </span>
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
      )}
      <MenuItem
        aria-keyshortcuts={findShortcut.ariaKeyShortcuts}
        onClick={() => controller.setFindOpen(!snapshot.findOpen)}
      >
        <Search />
        <span>
          <T>Find & Replace</T>
        </span>
        <MenuShortcut aria-hidden="true" dir="ltr">
          {findShortcut.display}
        </MenuShortcut>
      </MenuItem>
      {snapshot.editable ? (
        <>
          <MenuSeparator />
          <MenuItem
            aria-keyshortcuts={
              snapshot.canMoveBlockUp ? moveUpShortcut.ariaKeyShortcuts : undefined
            }
            disabled={!snapshot.canMoveBlockUp}
            onClick={blockAction("move-up")}
          >
            <ArrowUp />
            <span>
              <T>Move block up</T>
            </span>
            <MenuShortcut aria-hidden="true" dir="ltr">
              {moveUpShortcut.display}
            </MenuShortcut>
          </MenuItem>
          <MenuItem
            aria-keyshortcuts={
              snapshot.canMoveBlockDown ? moveDownShortcut.ariaKeyShortcuts : undefined
            }
            disabled={!snapshot.canMoveBlockDown}
            onClick={blockAction("move-down")}
          >
            <ArrowDown />
            <span>
              <T>Move block down</T>
            </span>
            <MenuShortcut aria-hidden="true" dir="ltr">
              {moveDownShortcut.display}
            </MenuShortcut>
          </MenuItem>
          <MenuItem
            aria-keyshortcuts={
              snapshot.canDuplicateBlock ? duplicateShortcut.ariaKeyShortcuts : undefined
            }
            disabled={!snapshot.canDuplicateBlock}
            onClick={blockAction("duplicate")}
          >
            <Copy />
            <span>
              <T>Duplicate block</T>
            </span>
            <MenuShortcut aria-hidden="true" dir="ltr">
              {duplicateShortcut.display}
            </MenuShortcut>
          </MenuItem>
          <MenuItem
            disabled={!snapshot.canDeleteBlock}
            variant="destructive"
            onClick={blockAction("delete")}
          >
            <Trash2 />
            <span>
              <T>Delete block</T>
            </span>
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

function LinkEditorTrigger({
  controller,
  active,
  handle,
  openRequest = 0,
  shortcut,
  triggerId,
  anchorOnly = false,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly active?: boolean;
  readonly handle: LinkEditorHandle;
  readonly openRequest?: number;
  readonly shortcut: ScientMarkdownShortcutPresentation;
  readonly triggerId: string;
  /** No button: only the place the link editor opens from (Link is in Insert). */
  readonly anchorOnly?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the link editor handle and acknowledges the controller's link-edit request
  useEffect(() => {
    if (openRequest === 0) return;
    handle.open(triggerId);
    controller.acknowledgeLinkEditRequest(openRequest);
  }, [controller, handle, openRequest, triggerId]);
  if (anchorOnly)
    return (
      <PopoverTrigger
        handle={handle}
        id={triggerId}
        nativeButton={false}
        render={
          <span
            className="pointer-events-none inline-block h-7 w-0 overflow-hidden"
            aria-hidden="true"
            tabIndex={-1}
          />
        }
      />
    );

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <PopoverTrigger
            handle={handle}
            id={triggerId}
            render={
              <button
                type="button"
                className={dockButtonClass(active)}
                aria-label={gt`Add or edit link`}
                aria-keyshortcuts={shortcut.ariaKeyShortcuts}
                data-preserve-icon-weight="true"
              >
                <WritingCommandIcon command="link" />
              </button>
            }
          />
        }
      />
      <TooltipPopup side="top">
        <DockTooltipContent label={messages(WRITING_COMMAND_LABELS.link)} shortcut={shortcut} />
      </TooltipPopup>
    </Tooltip>
  );
}

function LinkEditorPopup({
  active,
  controller,
  handle,
  documentArea,
}: {
  readonly active: boolean;
  readonly controller: ScientMarkdownEditorView;
  readonly handle: LinkEditorHandle;
  readonly documentArea: HTMLElement | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [href, setHref] = useState("");
  const [open, setOpen] = useState(false);
  // Remove acts on the text the editor opened on, so it shows while that is a link, even after
  // an undo that only moves the caret away.
  const [onLink, setOnLink] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const openedFromEditorRef = useRef(false);
  const returnFocusRef = useRef(false);

  const closeToEditor = () => {
    controller.focus();
    returnFocusRef.current = false;
    handle.close();
  };
  const popupRef = useRef<HTMLDivElement | null>(null);
  useFollowPopupTarget(controller, open, true);
  const caretAnchor = useCaretPopupAnchor(controller, documentArea, open, popupRef);
  const lost = usePopupTargetLost(controller, open);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (lost) return;
    if (controller.setLink(href)) {
      setHref("");
      closeToEditor();
    }
  };

  const remove = () => {
    if (lost) return;
    controller.removeLink();
    setHref("");
    closeToEditor();
  };

  return (
    <Popover
      handle={handle}
      onOpenChange={(nextOpen, details) => {
        setOpen(nextOpen);
        if (nextOpen) {
          openedFromEditorRef.current = details.reason === "imperative-action";
          returnFocusRef.current = false;
          setHref(controller.currentLink()?.href ?? "");
          setOnLink(active);
          return;
        }
        if (details.reason === "outside-press" || details.reason === "focus-out") {
          returnFocusRef.current = false;
        } else if (details.reason === "escape-key") {
          // Back to the text without scrolling it, as the editor focuses itself.
          if (openedFromEditorRef.current) controller.focus();
          returnFocusRef.current = !openedFromEditorRef.current;
        } else if (details.reason === "trigger-press") {
          returnFocusRef.current = true;
        }
      }}
    >
      {/* Whichever control opened it, the editor sits at the caret or selection, inside the
          document area. */}
      <PopoverPopup
        ref={popupRef}
        align="center"
        anchor={caretAnchor}
        collisionBoundary={documentArea ?? undefined}
        collisionAvoidance={{ fallbackAxisSide: "none" }}
        className="w-72 max-w-[min(calc(100vw-1rem),var(--available-width))]"
        padding="none"
        side="bottom"
        data-keybinding-capture=""
        initialFocus={inputRef}
        finalFocus={() => {
          const target = returnFocusRef.current;
          returnFocusRef.current = false;
          return target;
        }}
      >
        <div className="p-2">
          <form className="flex flex-col gap-2" onSubmit={submit}>
            <div className="flex items-center justify-between px-1">
              <PopoverTitle size="compact">{messages(WRITING_COMMAND_LABELS.link)}</PopoverTitle>
              {onLink ? (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-[11px] text-destructive hover:underline disabled:pointer-events-none disabled:opacity-64"
                  disabled={lost}
                  onClick={remove}
                >
                  <Trash2 className="size-3" />
                  <T context="button, removes the link">Remove</T>
                </button>
              ) : null}
            </div>
            <Input
              ref={inputRef}
              aria-label={gt`Link destination`}
              inputMode="url"
              placeholder={gt`https://... or relative path`}
              size="compact"
              value={href}
              onChange={(event) => setHref(event.target.value)}
            />
            <div className="flex items-center justify-end gap-1">
              <Button size="xs" type="button" variant="ghost" onClick={closeToEditor}>
                <T>Cancel</T>
              </Button>
              <Button disabled={lost || !href.trim()} size="xs" type="submit">
                <T context="button, applies the link">Apply</T>
              </Button>
            </div>
          </form>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function TableMenuItems({ controller }: { readonly controller: ScientMarkdownEditorView }) {
  const gt = useGT();
  const execute = (command: ScientMarkdownCommand) => {
    controller.execute(command);
  };

  return (
    <>
      <MenuItem onClick={() => execute("select-table")}>
        <TableIcon />
        <span>
          <T>Select whole table</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => execute("add-row-before")}>
        <ArrowUpToLine />
        <span>
          <T>Add row above</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("add-row-after")}>
        <ArrowDownToLine />
        <span>
          <T>Add row below</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => execute("add-column-before")}>
        <ArrowLeftToLine />
        <span>
          <T>Add column before</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("add-column-after")}>
        <ArrowRightToLine />
        <span>
          <T>Add column after</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem disabled title={gt`Markdown tables use one header row.`}>
        <PanelTop />
        <span>
          <T>Toggle header cell</T>
        </span>
      </MenuItem>
      <MenuItem disabled title={gt`Merged cells cannot be saved in a Markdown table.`}>
        <Merge />
        <span>
          <T>Merge selected cells</T>
        </span>
      </MenuItem>
      <MenuItem disabled title={gt`Merged cells cannot be saved in a Markdown table.`}>
        <Split />
        <span>
          <T>Split cell</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => execute("align-column-left")}>
        <AlignLeft />
        <span>
          <T>Align column left</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("align-column-center")}>
        <AlignCenter />
        <span>
          <T>Align column center</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("align-column-right")}>
        <AlignRight />
        <span>
          <T>Align column right</T>
        </span>
      </MenuItem>
      <MenuItem onClick={() => execute("align-column-default")}>
        <Eraser />
        <span>
          <T>Clear column alignment</T>
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem variant="destructive" onClick={() => execute("delete-row")}>
        <Rows3 />
        <span>
          <T>Delete row</T>
        </span>
      </MenuItem>
      <MenuItem variant="destructive" onClick={() => execute("delete-column")}>
        <Columns3 />
        <span>
          <T>Delete column</T>
        </span>
      </MenuItem>
      <MenuItem variant="destructive" onClick={() => execute("delete-table")}>
        <Trash2 />
        <span>
          <T>Delete table</T>
        </span>
      </MenuItem>
    </>
  );
}

export function TableActions({
  controller,
  snapshot,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  const gt = useGT();
  return (
    <span
      className="flex shrink-0 items-center gap-0.5"
      role="group"
      aria-label={gt`Table actions`}
    >
      <CommandButton
        controller={controller}
        command="add-row-after"
        label={gt`Add row below`}
        icon={<BetweenHorizontalEnd className="size-4" />}
      />
      <CommandButton
        controller={controller}
        command="add-column-after"
        label={gt`Add column after`}
        icon={<BetweenVerticalEnd className="size-4" />}
      />
      <DockDivider />
      <CommandButton
        controller={controller}
        command="align-column-left"
        label={gt`Align column left`}
        icon={<AlignLeft className="size-4" />}
        active={snapshot.tableAlignment === "left"}
      />
      <CommandButton
        controller={controller}
        command="align-column-center"
        label={gt`Align column center`}
        icon={<AlignCenter className="size-4" />}
        active={snapshot.tableAlignment === "center"}
      />
      <CommandButton
        controller={controller}
        command="align-column-right"
        label={gt`Align column right`}
        icon={<AlignRight className="size-4" />}
        active={snapshot.tableAlignment === "right"}
      />
    </span>
  );
}

/**
 * Floating formatting toolbar anchored just above the text selection. It is
 * portaled to its own host under the body and never participates in document
 * flow, so selecting text cannot shift the document. While the pointer is held down (drag or
 * double-click in progress) it stays hidden and appears on release.
 */
function SelectionToolbar({
  controller,
  linkEditorHandle,
  linkEditorTriggerId,
  snapshot,
  wikiLinkCandidates,
  recentWikiLinkPaths,
  onWikiLinkSelected,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly linkEditorHandle: LinkEditorHandle;
  readonly linkEditorTriggerId: string;
  readonly snapshot: ScientMarkdownEditorSnapshot;
  readonly wikiLinkCandidates: ReadonlyArray<ScientMarkdownWikiLinkCandidate>;
  readonly recentWikiLinkPaths: ReadonlyArray<string>;
  readonly onWikiLinkSelected: (path: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const ownerWindow = useOwnerWindow();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const host = useSelectionOverlayHost();
  const [anchor, setAnchor] = useState<{ left: number; top: number; bottom: number } | null>(null);
  const [place, setPlace] = useState<"above" | "below">("above");
  const [selectingWithPointer, setSelectingWithPointer] = useState(false);
  // While the size panel is open the toolbar stays put, so repeated + clicks hit the same spot.
  const [sizePanelOpen, setSizePanelOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks pointer-driven text selection via window pointer and blur listeners
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (toolbarRef.current?.contains(event.target as globalThis.Node)) return;
      if (!controller.containsEditorDomNode(event.target as globalThis.Node)) return;
      setSelectingWithPointer(true);
    };
    const finishPointerSelection = () => setSelectingWithPointer(false);
    ownerWindow.addEventListener("pointerdown", onPointerDown, true);
    ownerWindow.addEventListener("pointerup", finishPointerSelection, true);
    ownerWindow.addEventListener("pointercancel", finishPointerSelection, true);
    ownerWindow.addEventListener("blur", finishPointerSelection);
    return () => {
      ownerWindow.removeEventListener("pointerdown", onPointerDown, true);
      ownerWindow.removeEventListener("pointerup", finishPointerSelection, true);
      ownerWindow.removeEventListener("pointercancel", finishPointerSelection, true);
      ownerWindow.removeEventListener("blur", finishPointerSelection);
    };
  }, [controller, ownerWindow]);

  const measuredSelectionAnchor = useRef<ReturnType<typeof measureSelectionToolbarAnchor>>(null);
  const synchronizeSelectionAnchor = useEffectEvent((..._changes: readonly unknown[]) => {
    if (selectingWithPointer || sizePanelOpen) return;
    measuredSelectionAnchor.current = measureSelectionToolbarAnchor(
      controller,
      snapshot.editable,
      snapshot.selectionEmpty,
    );
    setAnchor(measuredSelectionAnchor.current);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the toolbar anchor in step with the editor controller's selection
  useLayoutEffect(
    () =>
      synchronizeSelectionAnchor(
        controller,
        selectingWithPointer,
        sizePanelOpen,
        snapshot.version,
        snapshot.editable,
        snapshot.selectionEmpty,
      ),
    [
      controller,
      selectingWithPointer,
      sizePanelOpen,
      snapshot.version,
      snapshot.editable,
      snapshot.selectionEmpty,
    ],
  );

  // Keep the toolbar glued to the selection while the document scrolls.
  const hasAnchor = anchor !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the toolbar anchor in step with window scroll and resize listeners
  useEffect(() => {
    if (!hasAnchor) return;
    const update = () => setAnchor(controller.selectionToolbarAnchor());
    ownerWindow.addEventListener("scroll", update, true);
    ownerWindow.addEventListener("resize", update);
    return () => {
      ownerWindow.removeEventListener("scroll", update, true);
      ownerWindow.removeEventListener("resize", update);
    };
  }, [controller, hasAnchor, ownerWindow]);

  // Clamp horizontally and flip below the selection when there is no room above.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and clamps or flips its anchor against the viewport before paint
  useLayoutEffect(() => {
    const element = toolbarRef.current;
    if (!element || anchor === null) return;
    const rect = element.getBoundingClientRect();
    const margin = 8;
    const half = rect.width / 2;
    const left = Math.min(
      Math.max(anchor.left, margin + half),
      ownerWindow.innerWidth - margin - half,
    );
    const fitsAbove = anchor.top - rect.height - margin >= margin;
    const nextPlace = fitsAbove ? "above" : "below";
    if (left !== anchor.left || nextPlace !== place) {
      setAnchor({ ...anchor, left });
      setPlace(nextPlace);
    }
  });

  if (!snapshot.editable || anchor === null || host === null) {
    return null;
  }

  const active = new Set(snapshot.activeMarks);
  const visible = !snapshot.selectionEmpty && !selectingWithPointer;
  return createPortal(
    <div
      ref={toolbarRef}
      className="scient-markdown-selection-toolbar"
      data-keybinding-capture=""
      role="toolbar"
      aria-label={gt`Text formatting`}
      aria-hidden={!visible}
      style={{
        left: anchor.left,
        top: place === "above" ? anchor.top : anchor.bottom,
        transform:
          place === "above" ? "translate(-50%, calc(-100% - 8px))" : "translate(-50%, 8px)",
        visibility: visible ? "visible" : "hidden",
        pointerEvents: visible ? "auto" : "none",
      }}
    >
      <CommandButton
        controller={controller}
        command="bold"
        label={messages(WRITING_COMMAND_LABELS.bold)}
        icon={<WritingCommandIcon command="bold" />}
        preserveIconWeight
        shortcut="bold"
        active={active.has("strong")}
      />
      <CommandButton
        controller={controller}
        command="italic"
        label={messages(WRITING_COMMAND_LABELS.italic)}
        icon={<WritingCommandIcon command="italic" />}
        active={active.has("em")}
        shortcut="italic"
      />
      <CommandButton
        controller={controller}
        command="underline"
        label={messages(WRITING_COMMAND_LABELS.underline)}
        icon={<WritingCommandIcon command="underline" />}
        active={active.has("underline")}
        shortcut="underline"
      />
      <CommandButton
        controller={controller}
        command="inline-code"
        label={messages(WRITING_COMMAND_LABELS.inlineCode)}
        icon={<WritingCommandIcon command="inlineCode" />}
        preserveIconWeight
        active={active.has("code")}
        shortcut="inlineCode"
      />
      <FontSizeButton controller={controller} snapshot={snapshot} onOpenChange={setSizePanelOpen} />
      <LinkEditorTrigger
        controller={controller}
        active={active.has("link")}
        handle={linkEditorHandle}
        shortcut={scientMarkdownShortcut("link")}
        triggerId={linkEditorTriggerId}
      />
      <ScientWikiLinkPicker
        controller={controller}
        candidates={wikiLinkCandidates}
        disabled={!snapshot.canSetWikiLink}
        openRequest={snapshot.wikiLinkEditRequest}
        recentPaths={recentWikiLinkPaths}
        selectedTarget={snapshot.selectedWikiLinkTarget}
        onLinked={onWikiLinkSelected}
      />
    </div>,
    host,
  );
}

function DocumentSettingsMenu({
  controller,
  snapshot,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <MenuSub open={open} onOpenChange={setOpen}>
      <MenuSubTrigger disabled={!snapshot.editable}>
        <T>Document settings</T>
      </MenuSubTrigger>
      <MenuSubPopup
        className="w-96 max-w-[calc(100vw-2rem)]"
        aria-label={gt`Document settings`}
        finalFocus={false}
      >
        {open ? (
          <MarkdownDocumentSettings
            font={snapshot.documentFont}
            disabled={!snapshot.editable || !snapshot.documentFontEditable}
            onApply={(font) => controller.setDocumentFont(font)}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </MenuSubPopup>
    </MenuSub>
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
  const slashItems =
    snapshot.slashQuery === null
      ? []
      : filterScientMarkdownSlashCommands(
          snapshot.slashQuery,
          controller.canInsertResults,
          messages,
        );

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
            <InsertMenuContent
              actions={markdownInsertActions(controller, openLinkEditor, messages)}
              layout={markdownInsertLayout}
              onInsertTable={(rows, columns) => {
                controller.insertTable({ rows, columns });
              }}
            />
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

      {snapshot.editable && snapshot.slashQuery !== null && slashItems.length > 0 ? (
        <div
          className="scient-markdown-slash-menu flex max-h-72 w-56 flex-col gap-0.5 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg"
          role="listbox"
          aria-label={gt`Insert block`}
        >
          <div className="px-2 py-1 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
            <T>Blocks</T>
          </div>
          {slashItems.map((item, index) => (
            <button
              key={item.command}
              type="button"
              role="option"
              aria-selected={index === snapshot.slashActiveIndex}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground",
                index === snapshot.slashActiveIndex &&
                  "bg-accent font-medium text-accent-foreground",
              )}
              onClick={() => controller.executeSlashCommand(item.command)}
            >
              {commandIcon(item.command)}
              <span>{messages(item.label)}</span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

function LibraryCitationMenu(props: {
  readonly controller: ScientMarkdownEditorView;
  readonly snapshot: ScientMarkdownEditorSnapshot;
}) {
  const gt = useGT();
  return (
    <div
      className="scient-markdown-slash-menu scient-markdown-citation-menu flex max-h-72 w-72 flex-col gap-0.5 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg"
      role="listbox"
      aria-label={gt`Cite from Library`}
    >
      <div className="px-2 py-1 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
        <T context="the project's library of sources">Library</T>
      </div>
      {props.snapshot.citationItems.map((item, index) => (
        <button
          key={item.sourceId}
          type="button"
          role="option"
          aria-selected={index === props.snapshot.citationActiveIndex}
          className={cn(
            "flex w-full flex-col items-start rounded-md px-2 py-1.5 text-start text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground",
            index === props.snapshot.citationActiveIndex && "bg-accent text-accent-foreground",
          )}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => props.controller.insertLibraryCitation(item.citationKey)}
        >
          <span className="w-full truncate font-medium">
            {item.label}
            <span className="ms-1.5 font-normal text-muted-foreground">@{item.citationKey}</span>
          </span>
          {item.title ? (
            <span className="w-full truncate text-muted-foreground">{item.title}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** Popover's side offset and collision padding, with a little to spare. */
const CARET_POPUP_GAP = 12;
/** A taller popup, such as the maths palette, scrolls within any height down to this. */
const CARET_POPUP_MIN_HEIGHT = 160;

/**
 * While `open`, a caret popup follows the text it opened on through edits: one session from open
 * to close. Once an edit changes that text, the popup stays, unable to act. With `link`, a caret
 * in or beside a link follows that whole link.
 */
function useFollowPopupTarget(controller: ScientMarkdownEditorView, open: boolean, link = false) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the editor's followed popup target from the popup's open to its close
  useLayoutEffect(() => {
    if (!open) return;
    controller.followPopupTarget(true, link);
    return () => controller.followPopupTarget(false);
  }, [controller, link, open]);
}

/**
 * A caret popup sits beside its followed text when it fits in the document area, else pinned
 * inside the area at the nearest edge: never hidden or outside the panel while it holds focus.
 */
function useCaretPopupAnchor(
  controller: ScientMarkdownEditorView,
  area: HTMLElement | null,
  open: boolean,
  popupRef: RefObject<HTMLDivElement | null>,
) {
  const [anchor, setAnchor] = useState<{
    readonly contextElement: Element;
    readonly getBoundingClientRect: () => DOMRect;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the editor's document and the document area's size while a caret popup is open, placing it before paint
  useLayoutEffect(() => {
    const dom = controller.view?.dom;
    if (!open || !dom) return;
    const last: { rect: DOMRect | null } = { rect: null };
    const target = () => {
      last.rect = controller.popupTargetRect() ?? last.rect;
      return last.rect;
    };
    // A new anchor object makes the positioner measure again.
    const place = () =>
      setAnchor({
        contextElement: dom,
        getBoundingClientRect: () => caretPopupRect(controller, area, popupRef.current, target),
      });
    place();
    const unsubscribe = controller.subscribe(place);
    const stopObserving = area ? observeResize(area, place) : () => {};
    return () => {
      unsubscribe();
      stopObserving();
    };
  }, [area, controller, open, popupRef]);
  return open ? (anchor ?? undefined) : undefined;
}

/** Whether an open caret popup's text was lost, so its actions are disabled. */
function usePopupTargetLost(controller: ScientMarkdownEditorView, open: boolean): boolean {
  const lost = () => open && controller.popupTargetLost();
  return useSyncExternalStore(controller.subscribe, lost, lost);
}

/** The box a caret popup is placed against; see `useCaretPopupAnchor`. */
function caretPopupRect(
  controller: ScientMarkdownEditorView,
  area: HTMLElement | null,
  popup: HTMLElement | null,
  followed: () => DOMRect | null,
): DOMRect {
  const { innerHeight, innerWidth } = controller.view?.dom.ownerDocument.defaultView ?? window;
  const box = area?.getBoundingClientRect();
  const top = Math.max(box?.top ?? 0, 0);
  const bottom = Math.min(box?.bottom ?? innerHeight, innerHeight);
  const left = Math.max(box?.left ?? 0, 0);
  const right = Math.min(box?.right ?? innerWidth, innerWidth);
  const target = followed() ?? controller.caretRect() ?? new DOMRect(left, top, 0, 0);
  const room =
    Math.min(popup?.getBoundingClientRect().height ?? 0, CARET_POPUP_MIN_HEIGHT) + CARET_POPUP_GAP;
  if (
    target.top >= top &&
    target.bottom <= bottom &&
    (bottom - target.bottom >= room || target.top - top >= room)
  )
    return target;
  // A line just inside the area: Popover would hide an anchor on or past its edge.
  const x = Math.min(Math.max(target.left + target.width / 2, left + 1), right - 1);
  return new DOMRect(x, target.top + target.bottom < top + bottom ? top + 1 : bottom - 1, 0, 0);
}

function measureSelectionToolbarAnchor(
  controller: ScientMarkdownEditorView,
  editable: boolean,
  selectionEmpty: boolean,
) {
  return !editable || selectionEmpty ? null : controller.selectionToolbarAnchor();
}
