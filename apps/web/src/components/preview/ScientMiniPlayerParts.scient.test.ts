import { describe, expect, it } from "vite-plus/test";

import { miniPlayerBubblePlacement } from "./ScientMiniPlayerParts";

describe("miniPlayerBubblePlacement", () => {
  it("puts the bubble above when it fits", () => {
    expect(miniPlayerBubblePlacement({ y: 38, height: 200 }, 700)).toEqual({
      below: false,
      inset: 0,
    });
  });

  it("puts the bubble below a frame near the top", () => {
    expect(miniPlayerBubblePlacement({ y: 12, height: 200 }, 700)).toEqual({
      below: true,
      inset: 0,
    });
    // Without a measured container, below counts as open.
    expect(miniPlayerBubblePlacement({ y: 12, height: 200 }, null)).toEqual({
      below: true,
      inset: 0,
    });
  });

  it("insets the page on the roomier side when neither fits", () => {
    expect(miniPlayerBubblePlacement({ y: 12, height: 676 }, 700)).toEqual({
      below: false,
      inset: 26,
    });
    expect(miniPlayerBubblePlacement({ y: 4, height: 676 }, 700)).toEqual({
      below: true,
      inset: 18,
    });
    // A frame taller than its container still leaves the bubble its whole space.
    expect(miniPlayerBubblePlacement({ y: -10, height: 800 }, 700)).toEqual({
      below: false,
      inset: 38,
    });
  });
});
