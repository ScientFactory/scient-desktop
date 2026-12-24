import { useRef, useState, type PointerEvent } from "react";
import { useGT } from "gt-react";
import type { Rect } from "./slides";

export function position(r: Rect, w: number, h: number) {
  return {
    left: (100 * r.x) / w + "%",
    top: (100 * r.y) / h + "%",
    width: (100 * r.width) / w + "%",
    height: (100 * r.height) / h + "%",
  };
}
export function Handles({
  box,
  width,
  height,
  picture,
  onMove,
}: {
  box: Rect;
  width: number;
  height: number;
  picture: boolean;
  onMove: (value: Rect) => void;
}) {
  const gt = useGT();
  const [outline, setOutline] = useState<Rect>();
  const drag = useRef<{ x: number; y: number; scale: number; resize: boolean } | undefined>(
    undefined,
  );
  function start(e: PointerEvent<HTMLButtonElement>, resize: boolean) {
    if (e.button !== 0) return;
    e.preventDefault();
    const slide = e.currentTarget.parentElement?.parentElement;
    if (!slide) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      scale: width / slide.getBoundingClientRect().width,
      resize,
    };
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const d = drag.current;
    if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const dx = (e.clientX - d.x) * d.scale,
      dy = (e.clientY - d.y) * d.scale;
    const w = Math.max(width / 40, Math.min(width - box.x, box.width + dx));
    const h = Math.max(height / 40, Math.min(height - box.y, box.height + dy));
    const factor = Math.min(w / box.width, h / box.height);
    setOutline(
      d.resize
        ? {
            ...box,
            width: picture ? box.width * factor : w,
            height: picture ? box.height * factor : h,
          }
        : {
            ...box,
            x: Math.max(0, Math.min(width - box.width, box.x + dx)),
            y: Math.max(0, Math.min(height - box.height, box.y + dy)),
          },
    );
  }
  function end() {
    if (outline) onMove(outline);
    cancel();
  }
  function cancel() {
    drag.current = undefined;
    setOutline(undefined);
  }
  return (
    <div
      className="pointer-events-none absolute z-20 outline-1 outline-blue-600"
      style={position(outline ?? box, width, height)}
    >
      <button
        type="button"
        aria-label={gt`Move object`}
        onPointerDown={(e) => start(e, false)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={cancel}
        className="pointer-events-auto absolute start-1/2 top-0 flex h-4 w-12 -translate-x-1/2 -translate-y-1/2 cursor-move touch-none items-center justify-center"
      >
        <span className="h-1.5 w-7 rounded-full border border-blue-600 bg-white" />
      </button>
      <button
        type="button"
        aria-label={gt`Resize object`}
        onPointerDown={(e) => start(e, true)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={cancel}
        className="pointer-events-auto absolute end-0 bottom-0 flex size-5 translate-x-1/2 translate-y-1/2 cursor-nwse-resize touch-none items-center justify-center"
      >
        <span className="size-2.5 rounded-full border border-blue-600 bg-white" />
      </button>
    </div>
  );
}
