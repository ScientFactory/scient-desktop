import { useGT, useMessages } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";
import { MaximizeIcon, MinusIcon, PlusIcon, ScanIcon } from "lucide-react";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { observeResize } from "~/lib/observeResize";
import { AttachmentImage } from "../media/AttachmentImage";
import { mediaFailureCopy } from "~/scient/fileSurfaces/fileFailureCopy";
import { FileSurfaceAction, FileSurfaceFailure } from "./fileSurfaceChrome";
// SCIENT-FORK:START — TIFF planes and value range
import { TiffPreviewSummary } from "~/scient/fileSurfaces/tiffPreview/TiffPreviewSummary";
import { isTiffPreview, useTiffPreview } from "~/scient/fileSurfaces/tiffPreview/useTiffPreview";
// SCIENT-FORK:END

export default function PreviewImageContent(props: {
  readonly src: string;
  readonly name: string;
  readonly mimeType?: string;
  readonly onError?: () => void;
}) {
  const gt = useGT();
  // SCIENT-FORK: failure copy in the active language.
  const messages = useMessages();
  const sizeFormat = new Intl.NumberFormat(useFormattingLocale());
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // SCIENT-FORK:START — a load failure renews the URL upstream; a format failure says why here.
  const tiff = useTiffPreview({
    src: props.src,
    enabled: isTiffPreview(props.name, props.mimeType),
    onLoadError: () => {
      setFailed(true);
      props.onError?.();
    },
  });
  // SCIENT-FORK:END
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the image viewport before paint and observe resizes to keep fit-to-view scaling accurate.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    // clientWidth rounds a fractional pane size up, and an image fitted to it overflows the pane.
    // The computed size keeps the fraction; it reads "auto" while an ancestor is display:none.
    const update = () => {
      const size = getComputedStyle(node);
      setViewport({
        width: Math.floor(Number.parseFloat(size.width) || 0),
        height: Math.floor(Number.parseFloat(size.height) || 0),
      });
    };
    update();
    return observeResize(node, update);
  }, []);
  const fit = natural.width
    ? Math.min(
        1,
        Math.max(1, viewport.width - 32) / natural.width,
        Math.max(1, viewport.height - 32) / natural.height,
      )
    : 1;
  const scale = zoom ?? fit;
  const changeZoom = (factor: number) => setZoom(Math.max(0.05, Math.min(8, scale * factor)));
  // SCIENT-FORK:START
  if (tiff?.failure)
    return <FileSurfaceFailure {...mediaFailureCopy("image", messages)} details={tiff.failure} />;
  // SCIENT-FORK:END
  // SCIENT-FORK: failure copy in the active language.
  if (failed) return <FileSurfaceFailure {...mediaFailureCopy("image", messages)} />;
  return (
    <>
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-1 text-xs text-muted-foreground">
        <span className="tabular-nums">
          {/* SCIENT-FORK:START */}
          {tiff?.info ? (
            <TiffPreviewSummary info={tiff.info} preview={tiff} />
          ) : /* SCIENT-FORK:END */ natural.width ? (
            `${sizeFormat.format(natural.width)} × ${sizeFormat.format(natural.height)}`
          ) : (
            gt("Loading image…")
          )}
        </span>
        <div className="flex items-center gap-1">
          <FileSurfaceAction
            label={gt("Zoom out")}
            disabled={!natural.width || scale <= 0.05}
            onPress={() => changeZoom(1 / 1.25)}
          >
            <MinusIcon className="size-3.5" />
          </FileSurfaceAction>
          <span className="min-w-10 text-center tabular-nums">{Math.round(scale * 100)}%</span>
          <FileSurfaceAction
            label={gt("Zoom in")}
            disabled={!natural.width || scale >= 8}
            onPress={() => changeZoom(1.25)}
          >
            <PlusIcon className="size-3.5" />
          </FileSurfaceAction>
          <FileSurfaceAction
            label={gt("Fit image")}
            pressed={zoom === null}
            onPress={() => setZoom(null)}
          >
            <ScanIcon className="size-3.5" />
          </FileSurfaceAction>
          <FileSurfaceAction
            label={gt("Actual image size")}
            pressed={zoom === 1}
            onPress={() => setZoom(1)}
          >
            <MaximizeIcon className="size-3.5" />
          </FileSurfaceAction>
        </div>
      </div>
      <div ref={ref} className="min-h-0 flex-1 overflow-auto">
        <div
          className="flex min-h-full min-w-full items-center justify-center p-4"
          style={{
            width: natural.width ? natural.width * scale + 32 : undefined,
            height: natural.height ? natural.height * scale + 32 : undefined,
          }}
        >
          <button
            type="button"
            aria-label={gt("Zoom {name}", { name: props.name })}
            className="shrink-0 cursor-zoom-in"
            onClick={() => setExpanded(true)}
          >
            {/* SCIENT-FORK:START — the decoded plane is drawn at the TIFF's true size. */}
            {tiff ? (
              tiff.url ? (
                <img
                  src={tiff.url}
                  alt={props.name}
                  className="block max-w-none"
                  style={
                    natural.width
                      ? { width: natural.width * scale, height: natural.height * scale }
                      : { maxWidth: "100%" }
                  }
                  onLoad={() => {
                    if (tiff.info) setNatural({ width: tiff.info.width, height: tiff.info.height });
                  }}
                />
              ) : null
            ) : (
              /* SCIENT-FORK:END */
              <AttachmentImage
                name={props.name}
                mimeType={props.mimeType}
                src={props.src}
                alt={props.name}
                className="block max-w-none"
                // A cached image has its natural size before onLoad runs, so it stays at 0x0 until the
                // fit scale is known instead of painting at full size for a frame.
                style={
                  natural.width
                    ? { width: natural.width * scale, height: natural.height * scale }
                    : { width: 0, height: 0 }
                }
                onLoad={(event) =>
                  setNatural({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  })
                }
                onError={() => {
                  setFailed(true);
                  props.onError?.();
                }}
              />
            )}
          </button>
        </div>
      </div>
      {expanded ? (
        <ExpandedImageDialog
          preview={{
            images: [
              // SCIENT-FORK:START — the dialog shows the plane already decoded.
              tiff?.url
                ? { src: tiff.url, name: props.name, mimeType: "image/png" }
                : // SCIENT-FORK:END
                  {
                    src: props.src,
                    name: props.name,
                    ...(props.mimeType ? { mimeType: props.mimeType } : {}),
                  },
            ],
            index: 0,
          }}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </>
  );
}
