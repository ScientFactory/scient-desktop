import { useGT } from "gt-react";
import {
  Fragment,
  type ComponentPropsWithRef,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
} from "react";

import { cn } from "~/lib/utils";

const SEGMENT_CLASS =
  "flex h-7 cursor-pointer items-center whitespace-nowrap px-2.5 font-medium text-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-transparent aria-disabled:cursor-default aria-disabled:hover:bg-transparent sm:text-xs";

export interface FileSelectionActions {
  readonly setToolbar: (toolbar: HTMLDivElement | null) => void;
  quote: () => void;
  comment?: (() => void) | undefined;
}

/**
 * What a selection can do: Ask in chat and Ask in side chat where the
 * conversation has them, and Highlight and Note where the document keeps annotations.
 */
export function CitationActionBar({
  ref,
  askInChatRef,
  ...props
}: {
  readonly ref: Ref<HTMLDivElement>;
  readonly style?: CSSProperties;
  /** Places the bar inside a surface, for an action that belongs to it. */
  readonly className?: string;
  readonly ownerId?: string | undefined;
  readonly pdf?: boolean;
  /** Replaces "Ask in chat" when the selection cannot be asked about. */
  readonly label?: string;
  readonly accessibleLabel?: string;
  readonly assistantCiteAction?: "enabled" | "disabled" | undefined;
  readonly disabled?: boolean;
  /** Stays focusable, unlike `disabled`, so the label is read out, not skipped. */
  readonly refused?: boolean;
  /** Absent when only the annotation actions apply. The click places the comment editor. */
  readonly onAskInChat?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  readonly onAskInSideChat?: (() => void) | undefined;
  readonly fileActions?: Omit<FileSelectionActions, "setToolbar"> | undefined;
  readonly onHighlight?: (() => void) | undefined;
  readonly onNote?: (() => void) | undefined;
  /** Reads the reply aloud from the selection's start. */
  readonly onReadFromHere?: (() => void) | undefined;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly "data-assistant-selection-menu"?: string;
  /** The "Ask in chat" button, for a surface that forwards its shortcut. */
  readonly askInChatRef?: Ref<HTMLButtonElement> | undefined;
} & Pick<ComponentPropsWithRef<"div">, "onBlur" | "onKeyUp" | "tabIndex">) {
  const gt = useGT();
  const label = props.label ?? gt`Ask in chat`;
  const segments = [
    { label: gt`Ask in side chat`, onClick: props.onAskInSideChat },
    {
      label: gt({ context: "verb, highlights the selection" })`Highlight`,
      onClick: props.onHighlight,
    },
    {
      label: gt({ context: "verb, adds a note to the selection" })`Note`,
      onClick: props.onNote,
    },
    {
      label: gt({ context: "verb, quotes selected code into the prompt" })`Quote`,
      onClick: props.fileActions?.quote,
    },
    {
      label: gt({ context: "verb, adds a comment on selected code" })`Comment`,
      onClick: props.fileActions?.comment,
    },
    { label: gt`Read from here`, onClick: props.onReadFromHere },
  ].flatMap((segment) => (segment.onClick ? [{ ...segment, onClick: segment.onClick }] : []));
  return (
    <div
      ref={ref}
      role="group"
      data-assistant-selection-menu={props["data-assistant-selection-menu"]}
      aria-label={gt`Ask about this selection`}
      data-writing-menu-owner={props.ownerId}
      data-pdf-ask-in-chat={props.pdf ? "" : undefined}
      className={cn(
        "surface-glass fixed z-50 flex max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg border border-border/60 text-foreground shadow-sm",
        props.className,
      )}
      style={props.style}
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={props.onKeyDown}
      onKeyUp={props.onKeyUp}
      onBlur={props.onBlur}
      tabIndex={props.tabIndex}
    >
      {props.onAskInChat ? (
        <button
          ref={askInChatRef}
          type="button"
          className={SEGMENT_CLASS}
          data-assistant-cite-action={props.assistantCiteAction}
          disabled={props.disabled}
          aria-disabled={props.refused || undefined}
          aria-label={props.accessibleLabel ?? label}
          onClick={props.onAskInChat}
        >
          <span aria-live="polite">{label}</span>
        </button>
      ) : null}
      {segments.map((segment, index) => (
        <Fragment key={segment.label}>
          {index > 0 || props.onAskInChat ? (
            <span aria-hidden className="w-px shrink-0 bg-border/60" />
          ) : null}
          <button type="button" className={SEGMENT_CLASS} onClick={segment.onClick}>
            {segment.label}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
