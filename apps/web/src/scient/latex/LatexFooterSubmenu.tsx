import { useId, type ReactNode } from "react";
import { MenuRadioGroup, MenuSub, MenuSubPopup, MenuSubTrigger } from "~/components/ui/menu";
import { DockCommandRadioItem } from "../writing/dockChrome";

/** Keep nested footer menus in the same selection and keyboard scope. */
export function LatexFooterSubmenu(props: {
  label: ReactNode;
  disabled?: boolean;
  /** Size the popup to its content instead of the default menu width. */
  contentSized?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <MenuSub>
      <MenuSubTrigger id={id} disabled={props.disabled}>
        {props.label}
      </MenuSubTrigger>
      <MenuSubPopup
        className={props.contentSized ? "w-max min-w-0 max-w-(--available-width)" : undefined}
        data-writing-menu-owner={id}
        data-dock-command-scope="latex"
        data-keybinding-capture=""
      >
        {props.children}
      </MenuSubPopup>
    </MenuSub>
  );
}

/** One footer radio group; choosing an option passes its value to `onChoose`. */
export function LatexRadioChoices<Value extends string>(props: {
  value: string;
  options: readonly { value: Value; label: ReactNode }[];
  onChoose: (value: Value) => void;
  size?: "default" | "compact";
  disabled?: boolean;
  description?: string | undefined;
}) {
  return (
    <MenuRadioGroup value={props.value}>
      {props.options.map((option) => (
        <DockCommandRadioItem
          key={option.value}
          value={option.value}
          size={props.size ?? "default"}
          disabled={props.disabled}
          aria-description={props.description}
          onClick={() => props.onChoose(option.value)}
        >
          {option.label}
        </DockCommandRadioItem>
      ))}
    </MenuRadioGroup>
  );
}
