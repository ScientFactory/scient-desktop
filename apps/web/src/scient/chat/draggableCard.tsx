import { useGT } from "gt-react";
import { GripHorizontalIcon } from "lucide-react";
import { useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from "react";

/** How far one arrow key press moves the card; with Shift, four times as far. */
const KEY_STEP = 16;
/** The card keeps this much of the window around it. */
const MARGIN = 8;

type Offset = { readonly x: number; readonly y: number };

/**
 * Lets a floating card be moved off the text it covers: a grip at its top drags it, or moves it
 * with the arrow keys. The card keeps its place beside its anchor, shifted by the move, until it
 * closes; it opens again where it was placed by its anchor.
 */
export function useDraggableCard(card: RefObject<HTMLElement | null>, open: boolean) {
  const [offset, setOffset] = useState<Offset>({ x: 0, y: 0 });
  if (!open && (offset.x !== 0 || offset.y !== 0)) setOffset({ x: 0, y: 0 });
  // The CSS `translate` property composes with the popup's own scale transition.
  const style: CSSProperties | undefined =
    offset.x === 0 && offset.y === 0 ? undefined : { translate: `${offset.x}px ${offset.y}px` };

  /**
   * Moves the card by `by` from where it was at `from`, never further past the window's edge; a
   * card the popover placed closer to the edge stays where it is on that side.
   */
  const moveFrom = (from: { rect: DOMRect; offset: Offset }, by: Offset) => {
    const view = card.current?.ownerDocument.defaultView ?? window;
    const { rect } = from;
    const clamp = (value: number, low: number, high: number) =>
      Math.min(Math.max(value, Math.min(0, low)), Math.max(0, high));
    const x = clamp(by.x, MARGIN - rect.left, view.innerWidth - MARGIN - rect.right);
    const y = clamp(by.y, MARGIN - rect.top, view.innerHeight - MARGIN - rect.bottom);
    setOffset({ x: from.offset.x + x, y: from.offset.y + y });
  };

  const handle = <CardGrip card={card} offset={offset} moveFrom={moveFrom} />;
  return { style, handle };
}

function CardGrip(props: {
  readonly card: RefObject<HTMLElement | null>;
  readonly offset: Offset;
  readonly moveFrom: (from: { rect: DOMRect; offset: Offset }, by: Offset) => void;
}) {
  const gt = useGT();
  const drag = useRef<{ pointerId: number; x: number; y: number; rect: DOMRect; offset: Offset }>(
    null,
  );
  const start = (event: PointerEvent<HTMLButtonElement>) => {
    const rect = props.card.current?.getBoundingClientRect();
    if (event.button !== 0 || !rect) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      rect,
      offset: props.offset,
    };
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const from = drag.current;
    if (from?.pointerId !== event.pointerId) return;
    props.moveFrom(from, { x: event.clientX - from.x, y: event.clientY - from.y });
  };
  const end = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  };
  return (
    <button
      type="button"
      aria-label={gt`Move`}
      aria-description={gt`Drag, or use the arrow keys, to move this card off what it covers.`}
      className="mx-auto -mt-1 mb-0.5 flex h-3.5 w-10 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground/70 outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground active:cursor-grabbing"
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(event) => {
        const step = event.shiftKey ? KEY_STEP * 4 : KEY_STEP;
        const by =
          event.key === "ArrowLeft"
            ? { x: -step, y: 0 }
            : event.key === "ArrowRight"
              ? { x: step, y: 0 }
              : event.key === "ArrowUp"
                ? { x: 0, y: -step }
                : event.key === "ArrowDown"
                  ? { x: 0, y: step }
                  : null;
        const rect = props.card.current?.getBoundingClientRect();
        if (!by || !rect) return;
        event.preventDefault();
        event.stopPropagation();
        props.moveFrom({ rect, offset: props.offset }, by);
      }}
    >
      <GripHorizontalIcon className="size-3.5" aria-hidden="true" />
    </button>
  );
}
