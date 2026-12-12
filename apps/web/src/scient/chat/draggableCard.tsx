import { useGT } from "gt-react";
import { GripHorizontalIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
} from "react";

import { observeResize } from "~/lib/observeResize";

/** How far one arrow key press moves the card; with Shift, four times as far. */
const KEY_STEP = 16;
/** The card keeps this much of the window around it. */
const MARGIN = 8;

type Offset = { readonly x: number; readonly y: number };

/**
 * The move left of `offset` once the card has `before` and `after` room to the window's edges: a
 * card that grew, or a window that shrank, gives back only as much of the move as it must.
 */
const pullBack = (offset: number, before: number, after: number) =>
  offset > 0 && after < 0
    ? offset - Math.min(offset, -after)
    : offset < 0 && before < 0
      ? offset + Math.min(-offset, -before)
      : offset;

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

  /** Gives back as much of the move as keeps the card, as now placed, inside the window. */
  const pullInside = (rect: DOMRect, view: Window) =>
    setOffset((current) => {
      const x = pullBack(current.x, rect.left - MARGIN, view.innerWidth - MARGIN - rect.right);
      const y = pullBack(current.y, rect.top - MARGIN, view.innerHeight - MARGIN - rect.bottom);
      return x === current.x && y === current.y ? current : { x, y };
    });

  const handle = (
    <CardGrip card={card} offset={offset} moveFrom={moveFrom} pullInside={pullInside} />
  );
  return { style, handle };
}

function CardGrip(props: {
  readonly card: RefObject<HTMLElement | null>;
  readonly offset: Offset;
  readonly moveFrom: (from: { rect: DOMRect; offset: Offset }, by: Offset) => void;
  readonly pullInside: (rect: DOMRect, view: Window) => void;
}) {
  const pullInside = useEffectEvent(props.pullInside);
  // The grip mounts with the card's content, after the popover has given the card its element.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pulls a moved card back inside the window when it grows, as a long comment makes it, when the popover places it anew, or when the window shrinks
  useEffect(() => {
    const node = props.card.current;
    if (!node) return;
    const view = node.ownerDocument.defaultView ?? window;
    const fit = () => pullInside(node.getBoundingClientRect(), view);
    const stopObserving = observeResize(node, fit);
    // The popover places the card by restyling the element around it.
    const placed = new MutationObserver(fit);
    if (node.parentElement)
      placed.observe(node.parentElement, { attributes: true, attributeFilter: ["style"] });
    view.addEventListener("resize", fit);
    return () => {
      stopObserving();
      placed.disconnect();
      view.removeEventListener("resize", fit);
    };
  }, [props.card]);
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
      className="mx-auto -mt-1 mb-0.5 flex h-3.5 w-10 cursor-grab touch-none items-center justify-center rounded-sm border border-transparent text-muted-foreground/70 outline-none hover:bg-accent hover:text-foreground focus-visible:border-ring focus-visible:text-foreground active:cursor-grabbing"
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
