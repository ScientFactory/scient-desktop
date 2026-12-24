import { T, useGT, useMessages } from "gt-react";
import { cn } from "~/lib/utils";
import { filterScientMarkdownSlashCommands } from "../prosemirror/commands";
import type { ScientMarkdownEditorSnapshot, ScientMarkdownEditorView } from "../prosemirror/view";
import { commandIcon } from "./MarkdownCommandButton";

/** The blocks that can replace what the writer types after `/`. */
export function SlashMenu({
  controller,
  query,
  activeIndex,
}: {
  readonly controller: ScientMarkdownEditorView;
  readonly query: string;
  readonly activeIndex: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const slashItems = filterScientMarkdownSlashCommands(
    query,
    controller.canInsertResults,
    messages,
  );
  if (slashItems.length === 0) return null;
  return (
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
          aria-selected={index === activeIndex}
          className={cn(
            "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground",
            index === activeIndex && "bg-accent font-medium text-accent-foreground",
          )}
          onClick={() => controller.executeSlashCommand(item.command)}
        >
          {commandIcon(item.command)}
          <span>{messages(item.label)}</span>
        </button>
      ))}
    </div>
  );
}

/** The Library sources that match what the writer types after `[@`. */
export function LibraryCitationMenu(props: {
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
