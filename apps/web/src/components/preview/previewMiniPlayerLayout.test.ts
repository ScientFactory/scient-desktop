import { describe, expect, it } from "vite-plus/test";

import {
  clampPreviewMiniPlayerPosition,
  clampPreviewMiniPlayerSize,
  PREVIEW_MINI_PLAYER_DEFAULT_SIZE,
  PREVIEW_MINI_PLAYER_DEFAULT_TOP,
  PREVIEW_MINI_PLAYER_EDGE_GAP,
  resolvePreviewMiniPlayerDefaultPosition,
  resizePreviewMiniPlayerRect,
  type PreviewMiniPlayerObstacles,
  resizePreviewMiniPlayer,
  resolvePreviewMiniPlayerFrame,
} from "./previewMiniPlayerLayout";

const container = { width: 1_000, height: 700 };
const source = { width: 1_600, height: 1_000 };
const gap = PREVIEW_MINI_PLAYER_EDGE_GAP;
const composer = { left: 100, right: 900, height: 150 };
const obstacles: PreviewMiniPlayerObstacles = { composer, detailsCard: null };
const tallComposer: PreviewMiniPlayerObstacles = {
  composer: { ...composer, height: 300 },
  detailsCard: null,
};

describe("resolvePreviewMiniPlayerFrame", () => {
  it("fits a portrait phone's default preview inside the default box", () => {
    expect(
      resolvePreviewMiniPlayerFrame({
        width: null,
        position: null,
        source: { width: 390, height: 844 },
        container,
      }),
    ).toMatchObject({ width: 148, height: 320 });
  });

  it("shrinks to the space above the composer without losing the stored width", () => {
    const frame = resolvePreviewMiniPlayerFrame({
      width: 800,
      position: { x: 100, y: 80 },
      source,
      container,
      obstacles: tallComposer,
    });
    expect(frame).toEqual({ x: 100, y: PREVIEW_MINI_PLAYER_EDGE_GAP, width: 602, height: 376 });
  });
});

describe("resizePreviewMiniPlayer", () => {
  const start = { x: 300, y: 200, width: 320, height: 200 };

  it("projects corner motion onto the aspect-ratio diagonal", () => {
    expect(
      resizePreviewMiniPlayer({
        start,
        direction: "southeast",
        delta: { x: 20, y: 100 },
        source,
        container,
      }),
    ).toEqual({ x: 300, y: 200, width: 379, height: 237 });
  });

  it("stops at the container edge in the drag direction", () => {
    expect(
      resizePreviewMiniPlayer({
        start: { x: 600, y: 12, width: 320, height: 200 },
        direction: "east",
        delta: { x: 500, y: 0 },
        source,
        container,
      }),
    ).toEqual({ x: 600, y: 12, width: 388, height: 243 });
  });
});

describe("clampPreviewMiniPlayerPosition", () => {
  it("opens at a useful default size", () => {
    expect(PREVIEW_MINI_PLAYER_DEFAULT_SIZE).toEqual({ width: 400, height: 260 });
  });

  it("opens centered across the upper portion of the app window", () => {
    expect(
      resolvePreviewMiniPlayerDefaultPosition(
        { width: 1_200, height: 800 },
        PREVIEW_MINI_PLAYER_DEFAULT_SIZE,
      ),
    ).toEqual({ x: 400, y: PREVIEW_MINI_PLAYER_DEFAULT_TOP });
  });

  it("keeps a dragged player within the app viewport", () => {
    expect(
      clampPreviewMiniPlayerPosition({ x: 900, y: -40 }, container, { width: 360, height: 240 }),
    ).toEqual({ x: 628, y: PREVIEW_MINI_PLAYER_EDGE_GAP });
  });

  it("can keep the player above a reserved bottom inset", () => {
    expect(
      clampPreviewMiniPlayerPosition(
        { x: 500, y: 448 },
        container,
        { width: 360, height: 240 },
        { composer: { left: 0, right: container.width, height: 160 }, detailsCard: null },
      ),
    ).toEqual({
      x: 500,
      y: 288,
    });
  });
});

describe("clampPreviewMiniPlayerSize", () => {
  it("allows resizing within the available viewport", () => {
    expect(
      clampPreviewMiniPlayerSize({ width: 520, height: 360 }, { width: 1_000, height: 700 }, 120),
    ).toEqual({ width: 520, height: 360 });
  });

  it("bounds oversized players above a reserved bottom inset", () => {
    expect(
      clampPreviewMiniPlayerSize(
        { width: 2_000, height: 2_000 },
        { width: 1_000, height: 700 },
        120,
      ),
    ).toEqual({ width: 976, height: 556 });
  });

  it("lets a tiny container win over the preferred minimum", () => {
    expect(
      clampPreviewMiniPlayerSize({ width: 360, height: 239 }, { width: 250, height: 180 }, 20),
    ).toEqual({ width: 226, height: 136 });
  });
});

describe("resizePreviewMiniPlayerRect", () => {
  const rect = { position: { x: 200, y: 160 }, size: { width: 320, height: 200 } };
  const container = { width: 1_000, height: 700 };

  it("anchors the opposite corner when resizing from the top left", () => {
    expect(
      resizePreviewMiniPlayerRect({
        rect,
        direction: "nw",
        delta: { x: -80, y: -40 },
        container,
      }),
    ).toEqual({ position: { x: 120, y: 120 }, size: { width: 400, height: 240 } });
  });

  it("resizes from individual edges without moving unrelated edges", () => {
    expect(
      resizePreviewMiniPlayerRect({
        rect,
        direction: "w",
        delta: { x: 40, y: 90 },
        container,
      }),
    ).toEqual({ position: { x: 240, y: 160 }, size: { width: 280, height: 200 } });
    expect(
      resizePreviewMiniPlayerRect({
        rect,
        direction: "s",
        delta: { x: 90, y: 60 },
        container,
      }),
    ).toEqual({ position: { x: 200, y: 160 }, size: { width: 320, height: 260 } });
  });

  it("honors viewport, reserved-inset, and minimum-size bounds from every direction", () => {
    expect(
      resizePreviewMiniPlayerRect({
        rect,
        direction: "nw",
        delta: { x: -1_000, y: -1_000 },
        container,
      }),
    ).toEqual({ position: { x: 12, y: 12 }, size: { width: 508, height: 348 } });
    expect(
      resizePreviewMiniPlayerRect({
        rect,
        direction: "se",
        delta: { x: 1_000, y: 1_000 },
        container,
        bottomInset: 120,
      }),
    ).toEqual({ position: { x: 200, y: 160 }, size: { width: 788, height: 408 } });
    expect(
      resizePreviewMiniPlayerRect({
        rect,
        direction: "nw",
        delta: { x: 1_000, y: 1_000 },
        container,
      }),
    ).toEqual({ position: { x: 280, y: 210 }, size: { width: 240, height: 150 } });
  });
});

describe("clampPreviewMiniPlayerPosition with composer obstacles", () => {
  it("slides sideways past the composer when that is the shorter move", () => {
    expect(
      clampPreviewMiniPlayerPosition(
        { x: 850, y: 500 },
        container,
        { width: 60, height: 150 },
        obstacles,
      ),
    ).toEqual({ x: composer.right + gap, y: 500 });
  });
});
