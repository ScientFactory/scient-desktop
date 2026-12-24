import type { ReactNode } from "react";
import { msg, T, useMessages } from "gt-react";
import { List, ListOrdered, ListTodo } from "lucide-react";
import { MenuRadioGroup, MenuSeparator } from "~/components/ui/menu";
import type { MessageResolver } from "~/i18n/messages";
import { DockCommandRadioItem as MenuRadioItem, DockMenu, MenuRow } from "../../writing/dockChrome";
import { WRITING_COMMAND_LABELS } from "../../writing/commandNames";
import type { ScientMarkdownCommand } from "../prosemirror/commands";
import type { ScientMarkdownEditorSnapshot, ScientMarkdownEditorView } from "../prosemirror/view";
import { scientMarkdownShortcut, type ScientMarkdownShortcutId } from "../shortcuts";
import { commandIcon } from "./MarkdownCommandButton";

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

export function ListsMenuItems({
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

export function ListsMenu({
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
