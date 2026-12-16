import type { ScopedThreadRef } from "@t3tools/contracts";
import { createStore } from "zustand";
import type { ThreadPanelPresentation } from "../../rightPanelLayout";
import type { DetailsCardMeasurement } from "./ChatCanvasContext";
import { resolveChatCanvasLayout, type ChatCanvasPreview } from "./chatCanvasLayout";
import { resolveThreadDetailsCardLayout } from "./threadDetailsCardLayout";
// SCIENT-FORK:START
import { currentInterfaceDirection } from "~/scient/bidi/interfaceDirection";
import { resolvePreviewMiniPlayerFrame } from "../preview/previewMiniPlayerLayout";
// SCIENT-FORK:END

interface CanvasEdges {
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ChatCanvasMeasurements {
  readonly width: number;
  readonly narrowestWidth?: number;
  readonly widestWidth?: number;
  readonly height: number;
  readonly padding: number;
  readonly maxChatWidth: number;
  readonly maxHtmlPreviewWidth: number;
  readonly minChatWidth: number;
  readonly detailsCardWidth: number;
  readonly composerHeight: number;
  readonly timelineGutter: number;
  /** The find bar's box in canvas coordinates while it is shown. */
  readonly findBar: CanvasEdges | null;
}

interface ChatCanvasStoreState {
  readonly measurements: ChatCanvasMeasurements;
  /**
   * The last measurement taken with the right panel open and with it closed. A thread switch can
   * open or close the panel, and laying out with the other state's width costs a second layout
   * pass before the first paint.
   */
  readonly measurementsByRightPanel: {
    readonly open?: ChatCanvasMeasurements;
    readonly closed?: ChatCanvasMeasurements;
  };
  readonly detailsCardMeasurement: DetailsCardMeasurement | null;
  readonly setMeasurements: (next: ChatCanvasMeasurements, rightPanelOpen: boolean) => void;
  readonly measureDetailsCard: (next: DetailsCardMeasurement) => void;
}

const INITIAL_MEASUREMENTS: ChatCanvasMeasurements = {
  width: 0,
  height: 0,
  // SCIENT-FORK:START — preserve the shared compact chat lane.
  padding: 20,
  // SCIENT-FORK:END
  maxChatWidth: 768,
  maxHtmlPreviewWidth: 768,
  minChatWidth: 640,
  detailsCardWidth: 280,
  composerHeight: 0,
  timelineGutter: 0,
  findBar: null,
};

const sameEdges = (a: CanvasEdges | null, b: CanvasEdges | null) =>
  a === b ||
  (a !== null && b !== null && a.left === b.left && a.right === b.right && a.bottom === b.bottom);

const sameMeasurements = (a: ChatCanvasMeasurements, b: ChatCanvasMeasurements) =>
  a.width === b.width &&
  a.narrowestWidth === b.narrowestWidth &&
  a.widestWidth === b.widestWidth &&
  a.height === b.height &&
  a.padding === b.padding &&
  a.maxChatWidth === b.maxChatWidth &&
  a.maxHtmlPreviewWidth === b.maxHtmlPreviewWidth &&
  a.minChatWidth === b.minChatWidth &&
  a.detailsCardWidth === b.detailsCardWidth &&
  a.composerHeight === b.composerHeight &&
  a.timelineGutter === b.timelineGutter &&
  sameEdges(a.findBar, b.findBar);

/**
 * One store per chat view: the canvas measures into it, and the chat view's
 * header controls derive the details card presentation from the same inputs.
 */
export const createChatCanvasStore = () =>
  createStore<ChatCanvasStoreState>()((set) => ({
    measurements: INITIAL_MEASUREMENTS,
    measurementsByRightPanel: {},
    detailsCardMeasurement: null,
    setMeasurements: (next, rightPanelOpen) =>
      set((state) => {
        const key = rightPanelOpen ? "open" : "closed";
        const known = state.measurementsByRightPanel[key];
        const measurements = known && sameMeasurements(known, next) ? known : next;
        if (measurements === known && measurements === state.measurements) return state;
        return {
          measurements,
          measurementsByRightPanel: { ...state.measurementsByRightPanel, [key]: measurements },
        };
      }),
    measureDetailsCard: (next) =>
      set((state) => {
        const current = state.detailsCardMeasurement;
        return current?.threadRef.environmentId === next.threadRef.environmentId &&
          current.threadRef.threadId === next.threadRef.threadId &&
          current.width === next.width &&
          current.fullContentHeight === next.fullContentHeight
          ? state
          : { detailsCardMeasurement: next };
      }),
  }));

export type ChatCanvasStore = ReturnType<typeof createChatCanvasStore>;

export const selectCanvasMeasurements = (state: ChatCanvasStoreState, rightPanelOpen: boolean) =>
  state.measurementsByRightPanel[rightPanelOpen ? "open" : "closed"] ?? state.measurements;

export function resolveChatCanvasModel({
  measurements,
  detailsCardMeasurement,
  threadRef,
  preview,
  detailsCardInlineOpen,
  // SCIENT-FORK: the interface's reading direction.
  direction = currentInterfaceDirection(),
}: {
  measurements: ChatCanvasMeasurements;
  detailsCardMeasurement: DetailsCardMeasurement | null;
  /** The thread whose details card sits on the canvas; other threads' measurements are stale. */
  threadRef: ScopedThreadRef | null;
  preview: ChatCanvasPreview | null;
  detailsCardInlineOpen: boolean;
  direction?: "ltr" | "rtl";
}) {
  const container = { width: measurements.width, height: measurements.height };
  const { findBar } = measurements;
  const detailsCardTopInset = findBar?.bottom ?? 0;
  const lane = { padding: measurements.padding, minChatWidth: measurements.minChatWidth };
  // The preview avoids where an open inline card would sit, whether or not a
  // preview overlap has pushed the card itself into popover mode.
  const preferredDetailsCard = resolveThreadDetailsCardLayout({
    container,
    narrowestWidth: measurements.narrowestWidth ?? measurements.width,
    width: measurements.detailsCardWidth,
    lane,
    frame: null,
    topInset: detailsCardTopInset,
  });
  const measuredHeight =
    threadRef !== null &&
    detailsCardMeasurement !== null &&
    detailsCardMeasurement.threadRef.environmentId === threadRef.environmentId &&
    detailsCardMeasurement.threadRef.threadId === threadRef.threadId &&
    detailsCardMeasurement.width === preferredDetailsCard?.width
      ? detailsCardMeasurement.fullContentHeight
      : null;
  // Only the mini player uses detailsCard.bottom; reserve the card's lane immediately on thread
  // switch when no preview is active so chat width stays steady until the card measures.
  const detailsCard =
    threadRef !== null &&
    preferredDetailsCard &&
    (measuredHeight === null ? preview === null : measuredHeight > 0)
      ? {
          left: preferredDetailsCard.x,
          right: preferredDetailsCard.x + preferredDetailsCard.width,
          bottom:
            preferredDetailsCard.y + Math.min(measuredHeight ?? 0, preferredDetailsCard.height),
        }
      : null;
  // SCIENT-FORK:START — the canvas is laid out along the reading direction: the page applies
  // the chat lane's insets and the details card from the reading start. The floating preview is
  // placed in screen pixels, so in a right-to-left interface its position is mirrored into the
  // layout and its frame mirrored back out.
  const mirrorX = (x: number, width: number) =>
    direction === "rtl" ? container.width - x - width : x;
  const readingPreview =
    preview?.position && direction === "rtl"
      ? {
          ...preview,
          position: {
            ...preview.position,
            x: mirrorX(
              preview.position.x,
              resolvePreviewMiniPlayerFrame({ ...preview, container }).width,
            ),
          },
        }
      : preview;
  // The find bar sits at the reading end, measured in screen pixels.
  const readingFindBar =
    findBar && direction === "rtl"
      ? { ...findBar, left: container.width - findBar.right, right: container.width - findBar.left }
      : findBar;
  const resolveLayout = (card: typeof detailsCard) =>
    resolveChatCanvasLayout({
      container,
      preview: readingPreview,
      padding: measurements.padding,
      maxChatWidth: measurements.maxChatWidth,
      maxHtmlPreviewWidth: measurements.maxHtmlPreviewWidth,
      minChatWidth: measurements.minChatWidth,
      composerHeight: measurements.composerHeight,
      detailsCard: card,
      findBar: readingFindBar,
    });
  const { layout: readingLayout, chatLaneInsetEnd } = clampToSettledLane(
    resolveLayout(detailsCardInlineOpen ? detailsCard : null),
    {
      measurements,
      preview: readingPreview,
      lane,
      topInset: detailsCardTopInset,
      cardWaitsForTransition:
        detailsCardInlineOpen && threadRef !== null && preferredDetailsCard === null,
    },
  );
  const layout = readingLayout.frame
    ? {
        ...readingLayout,
        frame: {
          ...readingLayout.frame,
          x: mirrorX(readingLayout.frame.x, readingLayout.frame.width),
        },
      }
    : readingLayout;
  // SCIENT-FORK:END
  // A closed card reports the presentation it would open in; otherwise opening it under a
  // dragged preview lands inline, flips to a closed popover, and the click does nothing.
  // Before it has measured, it is assumed to fill its column.
  const openCard =
    detailsCard ??
    (threadRef !== null && preferredDetailsCard && measuredHeight === null
      ? {
          left: preferredDetailsCard.x,
          right: preferredDetailsCard.x + preferredDetailsCard.width,
          bottom: preferredDetailsCard.y + preferredDetailsCard.height,
        }
      : null);
  // SCIENT-FORK: placed in reading coordinates, like the card.
  const openLayout =
    detailsCardInlineOpen || !openCard || !preview ? readingLayout : resolveLayout(openCard);
  const detailsCardPlacement = resolveThreadDetailsCardLayout({
    container,
    narrowestWidth: measurements.narrowestWidth ?? measurements.width,
    width: measurements.detailsCardWidth,
    lane,
    frame: openLayout.frame,
    overlapsDetailsCard: openLayout.overlapsDetailsCard,
    topInset: detailsCardTopInset,
  });
  const detailsCardMode: ThreadPanelPresentation = detailsCardPlacement ? "inline" : "popover";
  return {
    container,
    lane,
    layout,
    chatLaneInsetEnd,
    detailsCardTopInset,
    preferredDetailsCard,
    detailsCardPlacement,
    detailsCardMode,
  };
}

// An open card that fits only at the wide end of a panel transition appears when it ends. Until
// then the chat stays left of where that card will put it, so it never recenters and snaps back.
// Measurements trail the transition by a frame, so the pinned lane's end follows the live width.
function clampToSettledLane(
  layout: ReturnType<typeof resolveChatCanvasLayout>,
  {
    measurements,
    preview,
    lane,
    topInset,
    cardWaitsForTransition,
  }: {
    measurements: ChatCanvasMeasurements;
    preview: ChatCanvasPreview | null;
    lane: { padding: number; minChatWidth: number };
    topInset: number;
    cardWaitsForTransition: boolean;
  },
) {
  const widestWidth = measurements.widestWidth ?? measurements.width;
  const unchanged = { layout, chatLaneInsetEnd: `${layout.chat.insetEnd}px` };
  if (!cardWaitsForTransition || preview !== null) return unchanged;
  const container = { width: widestWidth, height: measurements.height };
  const card = resolveThreadDetailsCardLayout({
    container,
    width: measurements.detailsCardWidth,
    lane,
    frame: null,
    topInset,
  });
  if (!card) return unchanged;
  const settledLeft = resolveChatCanvasLayout({
    container,
    preview: null,
    padding: measurements.padding,
    maxChatWidth: measurements.maxChatWidth,
    minChatWidth: measurements.minChatWidth,
    detailsCard: { left: card.x, right: card.x + card.width, bottom: card.y + card.height },
  }).chat.left;
  const { chat, htmlPreview } = layout;
  const left = Math.min(chat.left, settledLeft);
  const laneEnd = settledLeft * 2 + chat.width;
  return {
    layout: {
      ...layout,
      htmlPreview: {
        left: Math.max(measurements.padding, htmlPreview.left - (chat.left - left)),
        width: htmlPreview.width,
      },
      chat: {
        left,
        width: chat.width,
        insetStart: 0,
        insetEnd: Math.max(0, measurements.width - laneEnd),
      },
    },
    // Centered while the canvas is narrower than the settled lane, pinned there once wider.
    chatLaneInsetEnd: `max(0px, 100% - ${laneEnd}px)`,
  };
}
