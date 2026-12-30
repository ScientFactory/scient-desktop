import { useGT } from "gt-react";
import { BookOpen, Pencil } from "lucide-react";
import { use } from "react";
import { createPortal } from "react-dom";

import { Button } from "~/components/ui/button";
import { ShelfHeaderContext } from "../documentShelf/ScientDocumentShelf";

/**
 * Switches an Office file between its reader and its editor. The view that is open renders it, as
 * only that view knows what has to happen before it is left.
 */
export function OfficeModeButton(props: {
  /** What a press does. `recover` opens the editor on edits left unsaved. */
  readonly to: "edit" | "recover" | "read";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const slot = use(ShelfHeaderContext);
  if (slot === null) return null;
  return createPortal(
    <Button size="xs" variant="ghost" disabled={props.disabled} onClick={props.onPress}>
      {props.to === "read" ? <BookOpen /> : <Pencil />}
      {props.to === "read"
        ? gt({ context: "button, leaves the editor to only read the file" })`Read`
        : props.to === "recover"
          ? gt`Recover edits`
          : gt`Edit`}
    </Button>,
    slot,
  );
}
