import type { CSSProperties, RefCallback } from "react";
import type { GraphicLayout } from "./scientTeX/view";

type Size = { width: number; height: number };
export function FigureImage({
  graphics,
  attachPreview,
  imageUrl,
  alt,
  intrinsic,
  size,
  failed,
  loaded,
  onReady,
  onError,
  onMeasure,
}: {
  graphics: GraphicLayout;
  attachPreview: RefCallback<HTMLElement | SVGElement>;
  imageUrl: string | null;
  alt: string;
  intrinsic: Size | null;
  size: Size | null;
  failed: boolean;
  loaded: boolean;
  onReady: () => void;
  onError: () => void;
  onMeasure: (size: Size) => void;
}) {
  const scaledWidth = graphics.scale && intrinsic ? intrinsic.width * graphics.scale : undefined;
  const style: CSSProperties = {
    width: scaledWidth ?? graphics.width,
    height: graphics.keepAspectRatio ? undefined : graphics.height,
    maxHeight: graphics.keepAspectRatio ? graphics.height : undefined,
    // An automatic width lets max-height constrain the box without stretching the photo.
    ...(graphics.keepAspectRatio && graphics.height && intrinsic
      ? {
          width: "auto",
          maxWidth: scaledWidth ? "min(" + scaledWidth + "px, 100%)" : graphics.width,
          aspectRatio: `${intrinsic.width} / ${intrinsic.height}`,
        }
      : {}),
  };
  if (graphics.trim && size && !failed) {
    const [left, bottom, right, top] = graphics.trim as [number, number, number, number];
    const width = size.width - left - right;
    const height = size.height - top - bottom;
    if (width > 0 && height > 0 && imageUrl) {
      const preferred = graphics.width ?? `${width}in`;
      const limit = graphics.height;
      return (
        <svg
          ref={attachPreview}
          role="img"
          aria-label={alt}
          data-latex-preview-state={loaded ? "ready" : "pending"}
          data-latex-image-trim="true"
          viewBox={`${left} ${top} ${width} ${height}`}
          preserveAspectRatio="none"
          style={{
            display: "block",
            maxWidth: "100%",
            overflow: graphics.clip ? "hidden" : "visible",
            width:
              graphics.keepAspectRatio && limit
                ? `min(${preferred}, calc(${height ? width / height : 1} * ${limit}))`
                : preferred,
            height: graphics.height && !graphics.keepAspectRatio ? limit || undefined : "auto",
            aspectRatio: `${width} / ${height}`,
          }}
        >
          <image
            href={imageUrl}
            width={size.width}
            height={size.height}
            preserveAspectRatio="none"
            onLoad={() => onReady()}
            onError={() => onError()}
          />
        </svg>
      );
    }
  }
  if (!graphics.trim && imageUrl !== null && !failed)
    return (
      <img
        ref={attachPreview}
        data-latex-preview-state={loaded ? "ready" : "pending"}
        alt={alt}
        draggable={false}
        onLoad={(event) => {
          onReady();
          onMeasure({
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          });
        }}
        onError={() => onError()}
        src={imageUrl}
        style={style}
      />
    );
  return (
    <div
      ref={attachPreview}
      tabIndex={0}
      data-latex-preview-state={failed ? "unavailable" : "pending"}
      className="scient-latex-figure-placeholder"
      role="img"
      aria-label={alt}
      style={style}
    >
      <span aria-hidden="true">{alt}</span>
    </div>
  );
}
