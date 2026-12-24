import { useAtomValue } from "@effect/atom-react";
import type { DeviceScreenSize } from "@t3tools/client-runtime/device/stream";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewStreamViewport } from "@t3tools/client-runtime/preview/server-browser-stream";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { FILL_PREVIEW_VIEWPORT } from "@t3tools/contracts/preview";
import * as Atom from "effect/reactivity/Atom";
import { create } from "zustand";

import { useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
import { rendersServerTabNatively } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { useBrowserLayoutZoomFactor } from "~/browser/useBrowserLayoutZoomFactor";
import {
  type PreviewMiniPlayerContent,
  type PreviewMiniPlayerSize,
  type PreviewMiniPlayerState,
  previewMiniPlayerSourceThreadRef,
} from "~/previewMiniPlayerStore";
import { useThreadPreviewState } from "~/previewStateStore";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import type { ChatCanvasPreview } from "../chat/chatCanvasLayout";
import { deviceScreenKey, deviceStreamScreenAtom } from "../device/deviceStreamScreen";
import {
  resolveDeviceMiniPlayerSourceSize,
  resolvePreviewMiniPlayerSourceSize,
} from "./previewMiniPlayerLayout";

// What the stream reports about its source. It lives outside the player so the
// chat canvas lays out the frame from the same source size the player uses. One
// slot is enough, since only the shown thread renders a player, and it keeps the
// store from collecting an entry for every tab a session ever streamed.
export const useStreamedSourceSize = create<{
  readonly key: string;
  readonly viewport: PreviewStreamViewport;
} | null>(() => null);

const NO_DEVICE_SCREEN_ATOM = Atom.make<DeviceScreenSize | null>(null).pipe(
  Atom.withLabel("device-stream-screen:none"),
);

export const streamedSourceKey = (threadRef: ScopedThreadRef, contentId: string) =>
  `${scopedThreadKey(threadRef)}\u0000${contentId}`;

// The mini player's device stream view, named so the canvas can read the
// screen size that view reports. Not per thread: only the active thread's player
// mounts, so switching threads that float the same device keeps its stream.
export const miniPlayerDeviceViewId = (
  threadRef: ScopedThreadRef,
  source: Extract<PreviewMiniPlayerContent, { kind: "device" }>,
) =>
  `preview-mini-player\u0000${deviceScreenKey(threadRef.environmentId, source.hostId, source.deviceId)}`;

export function useBrowserMiniPlayerSource(
  threadRef: ScopedThreadRef | null,
  content: Extract<PreviewMiniPlayerContent, { kind: "browser" }> | null,
) {
  const tabId = content?.tabId ?? null;
  const previewState = useThreadPreviewState(threadRef);
  const snapshot = tabId === null ? null : (previewState.sessions[tabId] ?? null);
  const runtimeTabId =
    threadRef && tabId !== null
      ? previewRuntimeTabId(threadRef, previewState.serverEpoch, tabId)
      : null;
  const desktopOverlay = tabId === null ? null : (previewState.desktopByTabId[tabId] ?? null);
  const layoutZoomFactor = useBrowserLayoutZoomFactor(desktopOverlay?.zoomFactor ?? 1);
  const fittedSourceContent = useBrowserSurfaceStore((state) =>
    runtimeTabId === null ? null : (state.byTabId[runtimeTabId]?.fittedSourceContent ?? null),
  );
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const serverTab =
    threadRef !== null &&
    snapshot?.runtime === "server" &&
    !rendersServerTabNatively(threadRef.environmentId, primaryEnvironmentId, snapshot);
  const streamViewport = useStreamedSourceSize((state) =>
    threadRef && content !== null && state?.key === streamedSourceKey(threadRef, content.id)
      ? state.viewport
      : null,
  );
  const sourceSize: PreviewMiniPlayerSize =
    serverTab && streamViewport
      ? streamViewport
      : resolvePreviewMiniPlayerSourceSize(
          snapshot?.viewport ?? FILL_PREVIEW_VIEWPORT,
          fittedSourceContent,
          layoutZoomFactor,
        );
  return { serverEpoch: previewState.serverEpoch, snapshot, desktopOverlay, serverTab, sourceSize };
}

/** The mini player as the chat canvas lays it out; null when no player renders. */
export function useThreadPreviewCanvasSource(
  threadRef: ScopedThreadRef | null,
  miniPlayer: PreviewMiniPlayerState | null,
): ChatCanvasPreview | null {
  const content = miniPlayer?.content ?? null;
  const browser = useBrowserMiniPlayerSource(
    threadRef && content?.kind === "browser"
      ? previewMiniPlayerSourceThreadRef(threadRef, content)
      : null,
    content?.kind === "browser" ? content : null,
  );
  const screen = useAtomValue(
    threadRef && content?.kind === "device"
      ? deviceStreamScreenAtom(miniPlayerDeviceViewId(threadRef, content))
      : NO_DEVICE_SCREEN_ATOM,
  );
  if (!miniPlayer || !content) return null;
  // SCIENT-FORK:START — static artifacts float in a portal and lay themselves out.
  if (content.kind === "static-artifact") return null;
  // SCIENT-FORK:END
  if (content.kind === "browser" && !browser.snapshot) return null;
  return {
    key: content.id,
    width: miniPlayer.size?.width ?? null,
    position: miniPlayer.position,
    source:
      content.kind === "browser"
        ? browser.sourceSize
        : resolveDeviceMiniPlayerSourceSize(content.platform, screen),
  };
}
