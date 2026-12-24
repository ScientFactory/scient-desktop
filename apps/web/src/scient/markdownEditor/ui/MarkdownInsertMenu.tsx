import { msg, T, useMessages } from "gt-react";
import { MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger } from "~/components/ui/menu";
import type { MessageResolver } from "~/i18n/messages";
import { WritingCommandIcon } from "../../writing/commandIcons";
import {
  InsertMenu,
  InsertMenuContent,
  type InsertMenuAction,
  type InsertMenuLayout,
} from "../../writing/InsertMenu";
import { WRITING_COMMAND_LABELS } from "../../writing/commandNames";
import type { ScientMarkdownCommand } from "../prosemirror/commands";
import type { ScientMarkdownEditorView } from "../prosemirror/view";
import { scientMarkdownShortcut } from "../shortcuts";
import { commandIcon } from "./MarkdownCommandButton";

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

export function InsertBlockMenu({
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

/** What the Insert menu holds, for the Document menu while the bar has no room for Insert. */
export function InsertBlockMenuItems({
  controller,
  openLinkEditor,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly openLinkEditor: () => void;
}) {
  const messages = useMessages();
  return (
    <InsertMenuContent
      actions={markdownInsertActions(controller, openLinkEditor, messages)}
      layout={markdownInsertLayout}
      onInsertTable={(rows, columns) => {
        controller.insertTable({ rows, columns });
      }}
    />
  );
}
