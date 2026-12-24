import { Fragment } from "react";
import { msg, type Msg, T, useGT, useMessages } from "gt-react";
import { MenuRadioGroup, MenuSeparator } from "~/components/ui/menu";
import type { MessageResolver } from "~/i18n/messages";
import { WritingCommandIcon } from "../../writing/commandIcons";
import { FontControls } from "../../writing/FontControls";
import {
  DockCommandCheckboxItem,
  DockCommandItem as MenuItem,
  DockCommandRadioItem as MenuRadioItem,
  MenuRow,
} from "../../writing/dockChrome";
import { WRITING_COMMAND_LABELS, type WritingCommandId } from "../../writing/commandNames";
import type { ScientMarkdownCommand } from "../prosemirror/commands";
import type { ScientMarkdownEditorSnapshot, ScientMarkdownEditorView } from "../prosemirror/view";
import { scientMarkdownShortcut, type ScientMarkdownShortcutId } from "../shortcuts";
import { commandIcon, MENU_ICON_CLASS } from "./MarkdownCommandButton";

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
export function MarkdownFontControls({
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

export function markdownTextContents(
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
