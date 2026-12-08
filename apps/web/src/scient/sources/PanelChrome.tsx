import { useGT } from "gt-react";
import { ChevronLeft, X } from "lucide-react";
import type { ReactNode } from "react";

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
        aria-label={gt`Dismiss source notification`}
        onClick={props.onDismiss}
      >
        <X />
      </Button>
    </div>
  );
}

/** Every Sources page keeps its content in one column; past 64rem only the side margins grow. */
export const SOURCES_COLUMN = "mx-auto w-full max-w-[64rem]";

/**
 * A Sources page's top row. Beside `start` (the Library's tabs), the actions fill an `@container`
 * asking 13rem, the Library's actions without labels, so every tab wraps at one width; each label's
 * `@max-[…]` is the room its row needs with it and the labels kept longer shown.
 */
export function PanelHeader(props: {
  readonly title?: ReactNode;
  readonly start?: ReactNode;
  readonly description?: string;
  readonly action?: ReactNode;
  readonly onBack?: () => void;
}) {
  const gt = useGT();
  const description = props.description ? (
    <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{props.description}</div>
  ) : null;
  return (
    <div className="@container flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2.5">
      {props.onBack ? (
        <Button variant="ghost" size="icon-sm" onClick={props.onBack} aria-label={gt`Go back`}>
          <ChevronLeft />
        </Button>
      ) : null}
      {props.start ? (
        <>
          {props.start}
          <div className="@container flex min-w-0 flex-[1_1_13rem] items-center justify-end gap-x-3">
            {description}
            {props.action}
          </div>
        </>
      ) : (
        <>
          <div className="min-w-0 flex-1">
            {props.title ? <div className="truncate text-sm font-medium">{props.title}</div> : null}
            {description}
          </div>
          {/* When the row cannot hold everything, the actions wrap to a line of their own. */}
          {props.action ? <div className="ml-auto min-w-0 max-w-full">{props.action}</div> : null}
        </>
      )}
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
