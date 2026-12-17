import { ArrowRightIcon } from "lucide-react";
import type { ReactNode } from "react";

/** The link or button around a `ScientStartItem`: the whole item is the click target. */
export const SCIENT_START_ITEM_CLASS =
  "group block w-full cursor-pointer rounded-xl px-3 py-3 text-start outline-none transition-colors hover:bg-foreground/[0.025] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60 sm:px-4";

/** A title with an arrow that moves on hover, over one line of description. */
export function ScientStartItem({
  title,
  description,
}: {
  readonly title: ReactNode;
  readonly description: string;
}) {
  return (
    <>
      <span className="flex min-h-5 items-center gap-2.5 text-sm font-medium tracking-subtle text-foreground transition-colors group-hover:text-foreground/75">
        {title}
        <ArrowRightIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-1 rtl:group-hover:-translate-x-1"
        />
      </span>
      <span className="mt-1 block text-sm leading-compact text-muted-foreground/80">
        {description}
      </span>
    </>
  );
}
