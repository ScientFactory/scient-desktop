import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { StarIcon, StarOffIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toggleThreadFavorite } from "./threadFavorites";

const stopRowActivation = (event: ReactMouseEvent | ReactPointerEvent) => {
  event.stopPropagation();
};

/**
 * The star a starred thread's row always shows, beside its pin; clicking it unstars the thread.
 * Starring an unstarred thread is the row's hover control (`ThreadFavoriteHoverButton`).
 */
export function ThreadFavoriteIndicator(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={gt`Remove from favorites`}
          aria-pressed
          data-testid="sidebar-thread-favorite"
          onPointerDown={stopRowActivation}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void toggleThreadFavorite(props.threadRef, true);
          }}
          className="group/unfavorite inline-flex shrink-0 cursor-pointer items-center rounded-sm text-warning outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={
        <>
          <T>Remove from favorites</T>
        </>
      }
    >
      <StarIcon
        aria-hidden
        className="size-3 shrink-0 fill-current group-hover/unfavorite:hidden group-focus-visible/unfavorite:hidden"
      />
      <StarOffIcon
        aria-hidden
        className="hidden size-3 shrink-0 group-hover/unfavorite:block group-focus-visible/unfavorite:block"
      />
    </SharedTooltipTrigger>
  );
}

/** Stars the row's thread; one of the row's hover controls, beside Snooze and Settle. */
export function ThreadFavoriteHoverButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly className?: string;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      side="inline-end"
      render={
        <button
          type="button"
          aria-label={gt`Add to favorites`}
          aria-pressed={false}
          data-testid="sidebar-thread-add-favorite"
          onPointerDown={stopRowActivation}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void toggleThreadFavorite(props.threadRef, false);
          }}
          className={cn(
            "inline-flex cursor-pointer items-center rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-warning",
            props.className,
          )}
        />
      }
      label={
        <>
          <T>Add to favorites</T>
        </>
      }
    >
      <StarIcon aria-hidden className="size-3" />
    </SharedTooltipTrigger>
  );
}
