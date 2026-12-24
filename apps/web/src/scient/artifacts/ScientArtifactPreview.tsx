"use client";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PictureInPicture2, RefreshCw } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { Button } from "~/components/ui/button";
import { StaticAssetImageSurface } from "~/components/preview/StaticAssetImageSurface";
import {
  StaticImageCopyButton,
  StaticImageDownloadButton,
} from "~/components/preview/StaticImageActionButtons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { selectThreadPreviewMiniPlayer, usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import type { PreviewStaticImageSurfaceDescriptor } from "~/previewStaticImageSurface";

import { toggleStaticArtifactFloating } from "./staticArtifactViewerActions";

export function ScientArtifactPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly artifact: PreviewStaticImageSurfaceDescriptor;
}) {
  const gt = useGT();
  const [refreshToken, setRefreshToken] = useState(0);
  const asset = useAssetUrlState(props.environmentId, props.artifact.resource);
  const assetUrl = asset._tag === "Success" ? asset.url : null;
  const miniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, props.threadRef),
  );
  const floated =
    miniPlayer?.content.kind === "static-artifact" &&
    miniPlayer.content.artifact.surfaceId === props.artifact.surfaceId;

  const toggleFloating = () => {
    toggleStaticArtifactFloating(props.threadRef, props.artifact);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div
        className="flex h-10 min-h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2 in-data-[preview-panel-mode=inline]:mb-3 in-data-[preview-panel-mode=inline]:h-7 in-data-[preview-panel-mode=inline]:min-h-7 in-data-[preview-panel-mode=inline]:border-b-transparent"
        data-surface-subheader
      >
        <span
          className="min-w-0 flex-1 truncate px-1 text-start text-xs text-muted-foreground"
          dir="auto"
        >
          {props.artifact.fileName}
        </span>
        <StaticImageCopyButton assetUrl={assetUrl} threadRef={props.threadRef} />
        <StaticImageDownloadButton
          assetUrl={assetUrl}
          fileName={props.artifact.fileName}
          threadRef={props.threadRef}
        />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setRefreshToken((value) => value + 1)}
                aria-label={gt`Reload figure`}
              />
            }
          >
            <RefreshCw />
          </TooltipTrigger>
          <TooltipPopup>
            <T>Reload figure</T>
          </TooltipPopup>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant={floated ? "secondary" : "ghost"}
                size="icon-xs"
                onClick={toggleFloating}
                aria-label={floated ? gt`Close floating figure` : gt`Float figure over chat`}
                aria-pressed={floated ? "true" : "false"}
              />
            }
          >
            <PictureInPicture2 className={floated ? "text-primary" : undefined} />
          </TooltipTrigger>
          <TooltipPopup>{floated ? gt`Close floating figure` : gt`Float over chat`}</TooltipPopup>
        </Tooltip>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <StaticAssetImageSurface
          environmentId={props.environmentId}
          image={props.artifact}
          refreshToken={refreshToken}
          className="absolute inset-0"
        />
      </div>
    </div>
  );
}
