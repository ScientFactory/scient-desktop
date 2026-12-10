import type { ReactNode } from "react";
import { ChevronLeft, Star } from "lucide-react";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { ScientTooltip } from "../presentation/ScientTooltip";
import { SOURCES_COLUMN } from "./PanelChrome";
export function CollectionDetailHeader({
  label,
  title,
  onBack,
  children,
}: {
  label: ReactNode;
  title: string;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border p-3">
      <Button variant="ghost" size="xs" onClick={onBack} aria-label={title}>
        <ChevronLeft />
        {label}
      </Button>
      <div className="min-w-0 flex-1" />
      {children}
    </div>
  );
}
export function CollectionDetailBody({ children }: { children: ReactNode }) {
  return (
    <ScrollArea className="min-h-0 flex-1">
      <article className={SOURCES_COLUMN + " space-y-6 p-4"}>{children}</article>
    </ScrollArea>
  );
}
export function CollectionStar({
  starred,
  label,
  onClick,
  disabled,
}: {
  starred: boolean;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <ScientTooltip content={label}>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={label}
        aria-pressed={starred}
        disabled={disabled}
        onClick={onClick}
      >
        <Star className={starred ? "fill-current" : undefined} />
      </Button>
    </ScientTooltip>
  );
}
