import { describe, expect, it } from "vite-plus/test";

import { miniPlayerBubblePlacement } from "./ScientMiniPlayerParts";

const container = { width: 1344, height: 700 };
const at = (y: number, height: number, x = 400) => ({ x, y, width: 320, height });

describe("miniPlayerBubblePlacement", () => {
  it("puts the bubble above when it fits", () => {
    expect(miniPlayerBubblePlacement(at(38, 200), container, null)).toEqual({
      below: false,
      inset: 0,
    });
  });

  it("puts the bubble below a frame near the top", () => {
    expect(miniPlayerBubblePlacement(at(12, 200), container, null)).toEqual({
      below: true,
      inset: 0,
    });
    // Without a measured container, below counts as open.
    expect(miniPlayerBubblePlacement(at(12, 200), null, null)).toEqual({ below: true, inset: 0 });
  });

  it("insets the page on the roomier side when neither fits", () => {
    expect(miniPlayerBubblePlacement(at(12, 676), container, null)).toEqual({
      below: false,
      inset: 26,
    });
    expect(miniPlayerBubblePlacement(at(4, 676), container, null)).toEqual({
      below: true,
      inset: 18,
    });
    // A frame taller than its container still leaves the bubble its whole space.
    expect(miniPlayerBubblePlacement(at(-10, 800), container, null)).toEqual({
      below: false,
      inset: 38,
    });
  });

  it("keeps the bubble off the composer and the find bar the frame keeps clear of", () => {
    const composer = { left: 300, right: 1000, height: 256 };
    // The frame ends at the composer's top: below is not free, so the page makes room above.
    expect(
      miniPlayerBubblePlacement(at(24, 420), container, { composer, detailsCard: null }),
    ).toEqual({ below: false, inset: 14 });
    // Beside the composer, below is free again.
    expect(
      miniPlayerBubblePlacement(at(24, 420, 1010), container, { composer, detailsCard: null }),
    ).toEqual({ below: true, inset: 0 });
    // A frame just under the find bar puts the bubble below, not over the bar.
    const findBar = { left: 300, right: 1000, bottom: 60 };
    expect(
      miniPlayerBubblePlacement(at(72, 200), container, { composer: null, detailsCard: findBar }),
    ).toEqual({ below: true, inset: 0 });
  });
});
