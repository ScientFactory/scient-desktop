import { AlertTriangle, Info, X } from "lucide-react";
import { useGT } from "gt-react";
import type { ReactNode, Ref } from "react";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { diffLines } from "diff";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

/** The action keeps its width. The full explanation stays available by focus or hover. */
export function FileNotice({
  ref,
  label,
  detail,
  children,
  info = false,
  wrap = false,
  id,
}: {
  ref?: Ref<HTMLDivElement>;
  label: string;
  detail?: string | undefined;
  children?: ReactNode;
  info?: boolean;
  /** Shows all of the text, with the actions below it where there is no room beside it. */
  wrap?: boolean;
  id?: string | undefined;
}) {
  const text = (
    <span
      id={id}
      className={cn("min-w-0 flex-1", wrap ? "basis-44 [overflow-wrap:anywhere]" : "truncate")}
    >
      {label}
    </span>
  );
  return (
    <div
      ref={ref}
      role={info ? "status" : "alert"}
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-1.5 scient-reading-micro text-foreground",
        wrap && "flex-wrap",
      )}
    >
      {info ? (
        <Info className="size-3.5 shrink-0 text-info" aria-hidden="true" />
      ) : (
        <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
      )}
      <Tooltip>
        <TooltipTrigger render={text} tabIndex={0} />
        <TooltipPopup>
          {label} {detail}
        </TooltipPopup>
      </Tooltip>
      {children}
    </div>
  );
}

export function MissingFileNotice({
  disabled,
  onRecreate,
  error,
}: {
  error?: string | null;
  disabled: boolean;
  onRecreate: () => void;
}) {
  const gt = useGT();
  return (
    <FileNotice
      label={error ?? gt`File missing. Edits unsaved.`}
      detail={gt`Your text is still here and hasn’t been saved anywhere.`}
    >
      <Button size="xs" disabled={disabled} onClick={onRecreate}>{gt`Recreate file`}</Button>
    </FileNotice>
  );
}

/** Compute only on demand. Bound work for unrelated or generated files. */
function ChangedLines({ draft, other }: { draft: string; other: string }) {
  const gt = useGT();
  const changes = diffLines(other, draft, { timeout: 50, maxEditLength: 1000 });
  if (!changes)
    return <p className="text-xs text-muted-foreground">{gt`Too many changes to preview.`}</p>;
  if (draft === other) return <p className="text-xs text-muted-foreground">{gt`No changes.`}</p>;
  let line = 1;
  const rows: ReactNode[] = [];
  for (const part of changes) {
    if (part.added || part.removed) {
      // diffLines groups adjacent edits. Give each changed line its own sign,
      // including empty lines, without marking visual wraps as extra edits.
      const lines = part.value.replace(/\r?\n$/, "").split(/\r?\n/);
      for (const [index, value] of lines.entries()) {
        rows.push(
          <div key={line + index} className="flex gap-2">
            <span aria-hidden="true" className={part.added ? "text-success" : "text-destructive"}>
              {part.added ? "+" : "−"}
            </span>
            <span dir="auto" className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {value}
            </span>
          </div>,
        );
      }
    } else if (rows.length && part !== changes.at(-1)) {
      rows.push(
        <div key={line} className="text-muted-foreground">
          …
        </div>,
      );
    }
    line += part.count;
  }
  return (
    <div className="max-h-28 overflow-auto overscroll-contain font-mono text-xs leading-5">
      {rows}
    </div>
  );
}

export function FileVersionReview({
  open,
  onOpenChange,
  draft,
  other,
  otherLabel,
  reviewDocumentId,
  finalFocus,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: string;
  other: string | null;
  otherLabel: string;
  reviewDocumentId?: string | undefined;
  finalFocus?: (() => boolean) | undefined;
  children: ReactNode;
}) {
  const gt = useGT();
  return (
    <Popover modal={false} open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        data-version-review={reviewDocumentId}
        disabled={other === null}
        render={<Button size="xs" variant="outline" />}
      >{gt`Review changes`}</PopoverTrigger>
      {open && other !== null ? (
        <PopoverPopup
          finalFocus={finalFocus}
          data-version-review={reviewDocumentId}
          align="end"
          width="sm"
          padding="comfortable"
          aria-label={gt`Review changes`}
        >
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
              <span>
                <span className="font-mono text-destructive">−</span> {otherLabel}
              </span>
              <span>
                <span className="font-mono text-success">+</span> {gt`Your version`}
              </span>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                focus="edge"
                className="ms-auto"
                aria-label={gt`Cancel`}
                onClick={() => onOpenChange(false)}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
            <ChangedLines draft={draft} other={other} />
            <div className="flex flex-wrap items-center justify-end gap-1 border-t border-border/60 pt-2">
              {children}
            </div>
          </div>
        </PopoverPopup>
      ) : null}
    </Popover>
  );
}
