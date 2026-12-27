import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DevicePlatform } from "@t3tools/contracts/device";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

import type { PreviewStaticImageSurfaceDescriptor } from "./previewStaticImageSurface";
// SCIENT-FORK:START — static artifact content for the floating player.
import {
  openContent,
  openPreviewArtifact,
  updatePreviewArtifact,
} from "./scientPreviewMiniPlayerArtifacts";
// SCIENT-FORK:END

export interface PreviewMiniPlayerPosition {
  readonly x: number;
  readonly y: number;
}

export interface PreviewMiniPlayerSize {
  readonly width: number;
  readonly height: number;
}

export interface PreviewMiniPlayerRect {
  readonly position: PreviewMiniPlayerPosition;
  readonly size: PreviewMiniPlayerSize;
}

export type PreviewMiniPlayerSource =
  | {
      readonly kind: "browser";
      readonly tabId: string;
      /** A side chat's tab floating over the chat whose panel hosts that side chat. */
      readonly threadId?: ThreadId;
    }
  | {
      readonly kind: "device";
      readonly hostId: string;
      readonly deviceId: string;
      readonly platform: DevicePlatform;
      readonly name: string;
    };

/** What the floating player actually shows, including a static artifact image. */
export type PreviewMiniPlayerContent =
  | {
      readonly kind: "browser";
      readonly id: string;
      readonly tabId: string;
      /** A side chat's tab floating over the chat whose panel hosts that side chat. */
      readonly threadId?: ThreadId;
    }
  | {
      readonly kind: "device";
      readonly id: string;
      readonly hostId: string;
      readonly deviceId: string;
      readonly platform: DevicePlatform;
      readonly name: string;
    }
  | {
      readonly kind: "static-artifact";
      readonly id: string;
      readonly artifact: PreviewStaticImageSurfaceDescriptor;
    };

export interface PreviewMiniPlayerState {
  readonly content: PreviewMiniPlayerContent;
  readonly position: PreviewMiniPlayerPosition | null;
  /** Browser height is derived from the live source ratio; artifacts retain free sizing. */
  readonly size: PreviewMiniPlayerSize | null;
}

interface PreviewMiniPlayerStoreState {
  readonly byThreadKey: Record<string, PreviewMiniPlayerState>;
  readonly open: (
    ref: ScopedThreadRef,
    source: PreviewMiniPlayerSource,
    position?: PreviewMiniPlayerPosition,
  ) => void;
  readonly openArtifact: (
    ref: ScopedThreadRef,
    artifact: PreviewStaticImageSurfaceDescriptor,
    position?: PreviewMiniPlayerPosition,
  ) => void;
  readonly updateArtifact: (
    ref: ScopedThreadRef,
    artifact: PreviewStaticImageSurfaceDescriptor,
  ) => void;
  readonly close: (ref: ScopedThreadRef) => void;
  /** `contentId` guards against a drag that outlives the content it started on. */
  readonly move: (
    ref: ScopedThreadRef,
    contentId: string,
    position: PreviewMiniPlayerPosition,
  ) => void;
  readonly resize: (ref: ScopedThreadRef, contentId: string, size: PreviewMiniPlayerSize) => void;
  readonly setRect: (ref: ScopedThreadRef, contentId: string, rect: PreviewMiniPlayerRect) => void;
  readonly removeThread: (ref: ScopedThreadRef) => void;
}

export function previewMiniPlayerSourceKey(source: PreviewMiniPlayerSource): string {
  return source.kind === "browser"
    ? `browser:${source.tabId}`
    : `device:${encodeURIComponent(source.hostId)}:${encodeURIComponent(source.deviceId)}`;
}

export const browserMiniPlayerSource = (
  tabId: string,
  threadId?: ThreadId,
): PreviewMiniPlayerSource => ({
  kind: "browser",
  tabId,
  ...(threadId === undefined ? {} : { threadId }),
});

function sourceContent(source: PreviewMiniPlayerSource): PreviewMiniPlayerContent {
  return { ...source, id: previewMiniPlayerSourceKey(source) };
}

/** The thread whose preview state backs a floating source shown over `ref`'s chat. */
export function previewMiniPlayerSourceThreadRef(
  ref: ScopedThreadRef,
  source: PreviewMiniPlayerSource | PreviewMiniPlayerContent, // SCIENT-FORK: Scient's player holds content.
): ScopedThreadRef {
  return source.kind === "browser" && source.threadId !== undefined
    ? scopeThreadRef(ref.environmentId, source.threadId)
    : ref;
}

export const usePreviewMiniPlayerStore = create<PreviewMiniPlayerStoreState>()((set) => ({
  byThreadKey: {},
  open: (ref, source, position) =>
    set((state) => {
      const threadKey = scopedThreadKey(ref);
      const current = state.byThreadKey[threadKey];
      const nextPosition = position ?? current?.position ?? null;
      const content = sourceContent(source);
      if (
        current?.content.id === content.id &&
        current.position?.x === nextPosition?.x &&
        current.position?.y === nextPosition?.y
      ) {
        return state;
      }
      return {
        byThreadKey: {
          ...state.byThreadKey,
          [threadKey]: openContent(current, content, position),
        },
      };
    }),
  // SCIENT-FORK:START — static artifact images in the floating player.
  openArtifact: (ref, artifact, position) =>
    set((state) => openPreviewArtifact(state, ref, artifact, position)),
  updateArtifact: (ref, artifact) => set((state) => updatePreviewArtifact(state, ref, artifact)),
  // SCIENT-FORK:END
  close: (ref) =>
    set((state) => {
      const threadKey = scopedThreadKey(ref);
      if (!(threadKey in state.byThreadKey)) return state;
      const { [threadKey]: _closed, ...byThreadKey } = state.byThreadKey;
      return { byThreadKey };
    }),
  move: (ref, contentId, position) =>
    set((state) => {
      const threadKey = scopedThreadKey(ref);
      const current = state.byThreadKey[threadKey];
      if (!current || current.content.id !== contentId) return state;
      if (current.position?.x === position.x && current.position?.y === position.y) return state;
      return {
        byThreadKey: {
          ...state.byThreadKey,
          [threadKey]: { ...current, position },
        },
      };
    }),
  resize: (ref, contentId, size) =>
    set((state) => {
      const threadKey = scopedThreadKey(ref);
      const current = state.byThreadKey[threadKey];
      if (!current || current.content.id !== contentId) return state;
      if (current.size?.width === size.width && current.size?.height === size.height) return state;
      return {
        byThreadKey: {
          ...state.byThreadKey,
          [threadKey]: { ...current, size },
        },
      };
    }),
  setRect: (ref, contentId, rect) =>
    set((state) => {
      const threadKey = scopedThreadKey(ref);
      const current = state.byThreadKey[threadKey];
      if (!current || current.content.id !== contentId) return state;
      if (
        current.position?.x === rect.position.x &&
        current.position?.y === rect.position.y &&
        current.size?.width === rect.size.width &&
        current.size?.height === rect.size.height
      ) {
        return state;
      }
      return {
        byThreadKey: {
          ...state.byThreadKey,
          [threadKey]: { ...current, position: rect.position, size: rect.size },
        },
      };
    }),
  removeThread: (ref) =>
    set((state) => {
      const threadKey = scopedThreadKey(ref);
      if (!(threadKey in state.byThreadKey)) return state;
      const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
      return { byThreadKey };
    }),
}));

export function selectThreadPreviewMiniPlayer(
  byThreadKey: Record<string, PreviewMiniPlayerState>,
  ref: ScopedThreadRef | null | undefined,
): PreviewMiniPlayerState | null {
  if (!ref) return null;
  return byThreadKey[scopedThreadKey(ref)] ?? null;
}

// SCIENT-FORK:START — Scient browser presentation matches the floating player by tab.
export function selectThreadPreviewMiniPlayerTabId(
  byThreadKey: Record<string, PreviewMiniPlayerState>,
  ref: ScopedThreadRef | null | undefined,
): string | null {
  const content = selectThreadPreviewMiniPlayer(byThreadKey, ref)?.content;
  return content?.kind === "browser" ? content.tabId : null;
}
// SCIENT-FORK:END
