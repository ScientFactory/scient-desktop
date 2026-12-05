import type { ReactNode } from "react";
import { useGT } from "gt-react";
import { X } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
export function CollectionSelectionBar({
  count,
  allVisibleSelected,
  selectAllLabel,
  onToggleAll,
  onClear,
  children,
  footer,
}: {
  count: number;
  allVisibleSelected: boolean;
  selectAllLabel: string;
  onToggleAll: () => void;
  onClear: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="@container/bulk mt-2 mb-1 ml-3 mr-4 shrink-0 text-sm">
      <div className="flex min-h-8 flex-wrap items-center gap-1">
        <Checkbox
          aria-label={allVisibleSelected ? gt("Clear selection") : selectAllLabel}
          checked={allVisibleSelected}
          indeterminate={!allVisibleSelected && count > 0}
          onCheckedChange={onToggleAll}
        />
        <span className="ms-2 me-auto whitespace-nowrap text-muted-foreground tabular-nums">
          {count > 0 || !footer ? gt("{count} selected", { count: count.toLocaleString() }) : null}
        </span>
        <div className="flex flex-wrap items-center gap-1 @max-[30rem]/bulk:-order-1 @max-[30rem]/bulk:basis-full">
          {children}
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Done selecting")}
          onClick={onClear}
        >
          <X />
        </Button>
      </div>
      {footer}
    </div>
  );
}
