import { useGT, useMessages } from "gt-react";
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useState } from "react";
import {
  MenuGroup,
  MenuGroupLabel,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";
import type { KeyboardScope } from "../keyboard/catalog";
import { eventStroke } from "../keyboard/keys";
import { ShortcutSequence } from "../keyboard/sequence";
import { WRITING_COMMAND_LABELS } from "./commandNames";
import { DockMenu } from "./dockChrome";

export type TextMenuContents = {
  paragraphStyle: ReactNode;
  formatting: ReactNode;
  font?: ReactNode;
  alignment?: ReactNode;
  direction?: ReactNode;
  directionLabel?: string;
  commandScope?: string;
  /**
   * Keyboard scope of the Formatting rows, whose `data-shortcut-command` is their command id: a
   * shortcut pressed in that menu runs its row with the user's current keys.
   */
  formattingScope?: KeyboardScope;
};

/**
 * Shared categories; each editor supplies only commands its source can store. They are sorted
 * by what a command acts on: the selected characters first, then the paragraph.
 */
export function TextMenuItems(props: TextMenuContents) {
  const gt = useGT();
  const [formattingKeys] = useState(() =>
    props.formattingScope ? new ShortcutSequence(props.formattingScope) : null,
  );
  // Formatting stays open, so its shortcuts stay with it: a listed one, sequences and function keys
  // included, acts like a click on its row (once, however long the keys are held), and any other
  // modified chord is dropped, since the editor or the app would act out of view and take focus.
  const formattingKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!formattingKeys) return;
    const popup = event.currentTarget;
    const row = (command: string | undefined) =>
      command === undefined
        ? null
        : popup.querySelector<HTMLElement>(`[data-shortcut-command="${CSS.escape(command)}"]`);
    const result = formattingKeys.peek(event.nativeEvent);
    if (result && (result.prefix || result.cancel || row(result.command))) {
      formattingKeys.handle(event.nativeEvent, (command) => {
        row(command)?.click();
        return true;
      });
      return;
    }
    // A sequence that ends on a command outside this menu leaves its last key to the menu.
    if (result?.command) formattingKeys.cancel();
    if ((event.ctrlKey || event.metaKey || event.altKey) && eventStroke(event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const category = (
    label: string,
    children: ReactNode,
    compact = false,
    onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void,
  ) => (
    <MenuSub>
      <MenuSubTrigger>{label}</MenuSubTrigger>
      <MenuSubPopup
        width={compact ? "compact" : "default"}
        className={compact ? "w-max" : "w-max min-w-48"}
        // Portaled apart from the root popup, so it repeats its marker.
        data-keybinding-capture=""
        data-dock-command-scope={props.commandScope}
        onKeyDown={onKeyDown}
      >
        {children}
      </MenuSubPopup>
    </MenuSub>
  );
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>{gt`Characters`}</MenuGroupLabel>
        {props.font ? category(gt`Font / Size`, props.font) : null}
        {category(
          gt({ context: "text formatting commands" })`Formatting`,
          props.formatting,
          false,
          formattingKeyDown,
        )}
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup>
        <MenuGroupLabel>{gt`Paragraph`}</MenuGroupLabel>
        {category(gt`Paragraph style`, props.paragraphStyle)}
        {props.alignment
          ? category(gt({ context: "text alignment" })`Alignment`, props.alignment)
          : null}
        {props.direction
          ? category(
              props.directionLabel ?? gt({ context: "text direction" })`Direction`,
              props.direction,
              true,
            )
          : null}
      </MenuGroup>
    </>
  );
}

export function TextMenu(props: TextMenuContents & { disabled?: boolean }) {
  const m = useMessages();
  const label = m(WRITING_COMMAND_LABELS.text);
  return (
    <DockMenu
      label={label}
      icon={<span className="text-[13px]">{label}</span>}
      disabled={props.disabled ?? false}
      commandScope={props.commandScope}
      popupClassName="w-max min-w-40"
    >
      <TextMenuItems {...props} />
    </DockMenu>
  );
}
