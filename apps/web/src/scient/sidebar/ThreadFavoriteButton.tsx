import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { StarIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toggleThreadFavorite } from "./threadFavorites";

const stopRowActivation = (event: ReactMouseEvent | ReactPointerEvent) => {
  event.stopPropagation();
};

/** Reserve one hit area so adding and removing a favorite never moves the button. */
export function ThreadFavoriteButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly favorite: boolean;
}) {
  const gt = useGT();
  const { favorite, threadRef } = props;
  return (
    <SharedTooltipTrigger
      side="inline-end"
      render={
        <button
          type="button"
          aria-label={favorite ? gt`Remove from favorites` : gt`Add to favorites`}
          aria-pressed={favorite}
          data-testid={favorite ? "sidebar-thread-favorite" : "sidebar-thread-add-favorite"}
          onPointerDown={stopRowActivation}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void toggleThreadFavorite(threadRef, favorite);
          }}
          className={cn(
            "ms-auto -me-1 inline-flex h-5 w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-foreground/60",
            favorite
              ? "thread-favorite text-warning"
              : "pointer-events-none text-muted-foreground opacity-0 hover:text-warning focus-visible:pointer-events-auto focus-visible:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100",
          )}
        />
      }
      label={favorite ? <T>Remove from favorites</T> : <T>Add to favorites</T>}
    >
      <StarIcon aria-hidden className={cn("size-3", favorite && "fill-current")} />
    </SharedTooltipTrigger>
  );
}
