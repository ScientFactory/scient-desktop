import { T, useGT } from "gt-react";
import { useState } from "react";
import type { SnapShotSource } from "@t3tools/contracts/chatAttachment";
import { SnapShotAttachmentDetails } from "~/components/chat/SnapShotAttachmentDetails";

import { cn } from "~/lib/utils";

export interface ScientChatImageItem {
  readonly id: string;
  readonly name: string;
  readonly previewUrl?: string | undefined;
  readonly source?: SnapShotSource | undefined;
}

function ScientChatImageTile(props: {
  readonly image: ScientChatImageItem;
  readonly onExpand: (imageId: string) => void;
  readonly onCopySnapshot?: ((imageId: string) => Promise<void>) | undefined;
}) {
  const gt = useGT();
  const onCopySnapshot = props.onCopySnapshot;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const previewAvailable =
    props.image.previewUrl !== undefined && failedUrl !== props.image.previewUrl;

  return (
    <div className="relative min-w-0 overflow-hidden rounded-lg border border-border/80 bg-background/70">
      {previewAvailable ? (
        <button
          aria-label={gt`Preview ${{ name: props.image.name }}`}
          className="block h-full min-h-20 w-full cursor-zoom-in"
          onClick={() => props.onExpand(props.image.id)}
          type="button"
        >
          {/* Isolate the thumbnail raster from nearby activity repaints in Chromium. */}
          <img
            alt={props.image.name}
            className="block h-auto max-h-[320px] w-full transform-gpu object-contain"
            crossOrigin="anonymous"
            decoding="async"
            loading="lazy"
            onError={() => setFailedUrl(props.image.previewUrl ?? null)}
            src={props.image.previewUrl}
          />
        </button>
      ) : (
        <div className="flex min-h-20 flex-col items-center justify-center gap-1 px-3 py-4 text-center">
          <span className="max-w-full truncate text-secondary-label text-xs">
            {props.image.name}
          </span>
          <span className="text-muted-foreground text-[11px]">
            <T>Preview unavailable</T>
          </span>
        </div>
      )}
      {previewAvailable && props.image.source?.kind === "snap-shot" ? (
        <SnapShotAttachmentDetails
          source={props.image.source}
          onCopySnapshot={onCopySnapshot ? () => onCopySnapshot(props.image.id) : undefined}
        />
      ) : null}
    </div>
  );
}

export function ScientChatImageGallery(props: {
  readonly className?: string | undefined;
  readonly images: ReadonlyArray<ScientChatImageItem>;
  readonly onExpand: (imageId: string) => void;
  readonly onCopySnapshot?: ((imageId: string) => Promise<void>) | undefined;
}) {
  const gt = useGT();
  if (props.images.length === 0) return null;
  return (
    <div
      aria-label={props.images.length === 1 ? gt`Image attachment` : gt`Image attachments`}
      className={cn(
        "grid w-full min-w-0 max-w-[720px] gap-2",
        props.images.length === 1 ? "grid-cols-1" : "grid-cols-2",
        props.className,
      )}
      role="group"
    >
      {props.images.map((image) => (
        <ScientChatImageTile
          image={image}
          key={image.id}
          onExpand={props.onExpand}
          onCopySnapshot={props.onCopySnapshot}
        />
      ))}
    </div>
  );
}
