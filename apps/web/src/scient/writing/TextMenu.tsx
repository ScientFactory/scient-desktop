import { useGT, useMessages } from "gt-react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import {
  MenuGroup,
  MenuGroupLabel,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";
import { eventStroke } from "../keyboard/keys";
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
   * The Formatting row a chord runs, by its `data-shortcut-command`, read from the user's current
   * keys for the commands that menu lists.
   */
  formattingShortcut?: (event: KeyboardEvent) => string | undefined;
};

/**
 * Shared categories; each editor supplies only commands its source can store. They are sorted
 * by what a command acts on: the selected characters first, then the paragraph.
 */
export function TextMenuItems(props: TextMenuContents) {
  const gt = useGT();
  // Formatting stays open, so its chords stay with it: a listed one acts like a click on its row,
  // and any other is dropped, since the editor or the app would act out of view and take focus.
  const formattingKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!(event.ctrlKey || event.metaKey || event.altKey) || !eventStroke(event.nativeEvent))
      return;
    const command = props.formattingShortcut?.(event.nativeEvent);
    event.preventDefault();
    event.stopPropagation();
    if (command)
      event.currentTarget
        .querySelector<HTMLElement>(`[data-shortcut-command="${CSS.escape(command)}"]`)
        ?.click();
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
