import { ArtworkTools } from "./ArtworkTools";
import { DockButton } from "../writing/dockChrome";
import { Play } from "lucide-react";
import { T, useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { observeLatexWidth } from "./observeLatexWidth";

export type PaintDrawing = (target: {
  canvas: { readonly current: HTMLCanvasElement | null };
  widthInches: number;
  rasterPixelRatio: number;
  setStatus: (message: string | null) => void;
}) => () => void;

export function DrawingCanvas(props: {
  paint: PaintDrawing;
  label?: string | undefined;
  schematic?: React.ReactNode;
}) {
  const gt = useGT();
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const requested = useRef(false);
  const [widthInches, setWidthInches] = useState<number | null>(null);
  const rasterPixelRatio = Math.min(3, Math.max(2, window.devicePixelRatio || 1));

  const { paint } = props;
  const [permission, setPermission] = useState<{ paint: PaintDrawing; attempt: number } | null>(
    null,
  );
  const admitted = permission?.paint === paint;
  if (permission && !admitted) setPermission(null);
  const [result, setResult] = useState<{
    permission: typeof permission;
    width: number;
    ratio: number;
    message: string | null;
  } | null>(null);
  const status = !admitted
    ? null
    : result?.permission === permission &&
        result.width === widthInches &&
        result.ratio === rasterPixelRatio
      ? result.message
      : gt`Rendering drawing…`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the containing panel DOM node width until unmount
  useLayoutEffect(() => {
    const panel = root.current?.closest<HTMLElement>("[data-ink-artwork]");
    if (!panel) return;
    return observeLatexWidth(panel, (width) => {
      setWidthInches(Math.max(0.1, Math.min(30, width / 96)));
    });
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules drawing into a mounted canvas and releases the raster job when the request changes
  useEffect(() => {
    if (!admitted || widthInches === null) {
      requested.current = false;
      return;
    }
    let cancel: (() => void) | undefined;
    const timer = window.setTimeout(
      () => {
        requested.current = true;
        cancel = paint({
          canvas,
          widthInches,
          rasterPixelRatio,
          setStatus: (message) =>
            setResult({ permission, width: widthInches, ratio: rasterPixelRatio, message }),
        });
      },
      requested.current ? 150 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      cancel?.();
    };
  }, [admitted, permission, paint, widthInches, rasterPixelRatio]);
  const request = () => setPermission({ paint, attempt: (permission?.attempt ?? 0) + 1 });
  return (
    <div ref={root} tabIndex={0} className="scient-latex-tikz" contentEditable={false}>
      {(!admitted || status !== null) &&
        (props.schematic ?? <span>{props.label ?? gt`Protected drawing`}</span>)}
      <ArtworkTools root={root}>
        <DrawingPermission admitted={admitted} request={request} />
        {admitted && status !== null && (
          <div className="scient-latex-tikz-status" role="status">
            {status}
          </div>
        )}
      </ArtworkTools>
      <canvas
        ref={canvas}
        role="img"
        aria-label={props.label ?? gt`TikZ drawing`}
        hidden={!admitted || status !== null}
      />
    </div>
  );
}

function DrawingPermission({ admitted, request }: { admitted: boolean; request: () => void }) {
  const gt = useGT();
  const [show, setShow] = useState(false);
  return (
    <>
      <DockButton
        label={gt`Drawing preview`}
        icon={<Play />}
        active={show}
        onClick={() => setShow(!show)}
      />
      {show && (
        <div className="order-last basis-full text-xs">
          <p>
            <T>
              Only run trusted drawings. TeX/Lua runs the drawing and preamble with filesystem
              access, outside a sandbox.
            </T>
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setShow(false);
              request();
            }}
          >
            {admitted ? gt`Run drawing preview again` : gt`Run this drawing preview`}
          </Button>
        </div>
      )}
    </>
  );
}
