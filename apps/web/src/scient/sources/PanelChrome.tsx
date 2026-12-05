import "./sources-list.css";
import { useGT } from "gt-react";
import { ChevronLeft, Search, X } from "lucide-react";
import type { ReactNode } from "react";

import { Input } from "../../components/ui/input";
import { Button } from "../../components/ui/button";

export function SourceErrorBanner(props: {
  readonly message: string;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  return (
    <div className="m-3 flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      <span className="min-w-0 flex-1">{props.message}</span>
      <Button
        size="icon-xs"
        variant="ghost-destructive"
        className="shrink-0"
        aria-label={gt("Dismiss source notification")}
        onClick={props.onDismiss}
      >
        <X />
      </Button>
    </div>
  );
}

/** Every Sources page keeps its content in one column; past 64rem only the side margins grow. */
export const SOURCES_COLUMN = "mx-auto w-full max-w-[64rem]";

export const COLLECTION_ROW =
  "group @container/row flex w-full items-center gap-2 rounded-xl px-2 py-1.5 transition-colors hover:bg-foreground/[0.045]";
export const COLLECTION_ROW_BUTTON =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md px-1 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export function CollectionListRow(props: {
  divided: boolean;
  heading?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div data-sources-item className={`relative ${SOURCES_COLUMN}`}>
      {props.heading}
      <div
        className={`sources-row-tile mx-3 border-t ${props.divided ? "border-border" : "border-transparent"}`}
      >
        {props.children}
      </div>
    </div>
  );
}

/**
 * The top row of a Sources page. The panel's tab already names the Library, so its list leads
 * with `start` (the scope switch) and no title; a page reached from it names itself beside Back.
 */
export function PanelHeader(props: {
  readonly title?: ReactNode;
  readonly start?: ReactNode;
  readonly description?: string;
  readonly action?: ReactNode;
  readonly onBack?: () => void;
}) {
  const gt = useGT();
  return (
    <div className="@container flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2.5">
      {props.onBack ? (
        <Button variant="ghost" size="icon-sm" onClick={props.onBack} aria-label={gt("Go back")}>
          <ChevronLeft />
        </Button>
      ) : null}
      {props.start}
      <div className="min-w-0 flex-1">
        {props.title ? <div className="truncate text-sm font-medium">{props.title}</div> : null}
        {props.description ? (
          <div className="truncate text-xs text-muted-foreground">{props.description}</div>
        ) : null}
      </div>
      {/* When the row cannot hold everything, the actions wrap to a line of their own. */}
      {props.action ? <div className="ml-auto min-w-0 max-w-full">{props.action}</div> : null}
    </div>
  );
}

export function CenteredState(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description?: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center text-center">
        <div className="mb-3 text-muted-foreground [&_svg]:size-6">{props.icon}</div>
        <h2 className="text-base font-medium">{props.title}</h2>
        {props.description ? (
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{props.description}</p>
        ) : null}
        {props.action ? <div className="mt-4">{props.action}</div> : null}
      </div>
    </div>
  );
}

export function CollectionSearchBar({
  label,
  placeholder,
  clearLabel,
  value,
  onChange,
  children,
}: {
  label: string;
  placeholder: string;
  clearLabel: string;
  value: string;
  onChange: (value: string) => void;
  children?: ReactNode;
}) {
  return (
    <div className="@container mx-3 mt-2 mb-1 flex min-h-8 items-center gap-1 rounded-md text-sm text-muted-foreground">
      <div className="flex min-w-0 flex-1 cursor-text items-center gap-2 rounded-md px-2 transition-colors hover:bg-accent hover:text-accent-foreground focus-within:bg-accent focus-within:text-accent-foreground">
        <Search
          className="size-4 shrink-0 text-muted-foreground/80 @max-[20rem]:hidden"
          aria-hidden="true"
        />
        <Input
          nativeInput
          unstyled
          type="search"
          aria-label={label}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          size="inline"
          className="min-w-0 flex-1"
        />
        {value ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={clearLabel}
            onClick={() => onChange("")}
          >
            <X />
          </Button>
        ) : null}
      </div>
      {children}
    </div>
  );
}
