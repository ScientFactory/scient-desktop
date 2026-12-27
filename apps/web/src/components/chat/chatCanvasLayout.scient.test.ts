import { describe, expect, it } from "vite-plus/test";
import { resolveChatCanvasLayout, type ChatCanvasPreview } from "./chatCanvasLayout";
import { resolveThreadDetailsCardLayout } from "./threadDetailsCardLayout";

const preview: ChatCanvasPreview = {
  key: "browser:one",
  width: null,
  position: null,
  source: {
    width: 1600,
    height: 1000,
  },
};

describe("chat canvas layout", () => {
  it("ends the overlap when the composer pushes a dropped player clear of the chat", () => {
    const result = resolveChatCanvasLayout({
      container: { width: 1500, height: 900 },
      preview: { ...preview, position: { x: 150, y: 688 } },
      composerHeight: 720,
    });
    expect(result.frame!.x + result.frame!.width).toBeLessThanOrEqual(result.chat.left);
    expect(result.overlapsChat).toBe(false);
  });

  it("tells the controls bubble about the composer and find bar the frame keeps clear of", () => {
    const findBar = { left: 900, right: 1300, bottom: 60 };
    const result = resolveChatCanvasLayout({
      container: { width: 1344, height: 900 },
      preview: { ...preview, position: { x: 400, y: 100 } },
      composerHeight: 180,
      findBar,
    });
    expect(result.frameObstacles).toEqual({
      composer: {
        left: result.chat.left,
        right: result.chat.left + result.chat.width,
        height: 180,
      },
      detailsCard: findBar,
    });
  });
});

describe("workspace card beside chat", () => {
  const withCard = (width: number, player: ChatCanvasPreview | null = null, maxChatWidth = 736) =>
    resolveChatCanvasLayout({
      container: {
        width,
        height: 900,
      },
      maxChatWidth,
      composerHeight: 180,
      detailsCard: {
        left: width - 292,
        right: width - 12,
        bottom: 400,
      },
      preview: player,
    });
  // regression: 511bc318c4 fix(alignment): preserve Scient presentation and guarded reload
  it("preserves readable chat and card clearance across compact desktop widths", () => {
    for (let width = 984; width <= 1440; width++) {
      const container = {
        width,
        height: 900,
      };
      const card = resolveThreadDetailsCardLayout({
        container,
        lane: {
          padding: 20,
          minChatWidth: 640,
        },
        width: 280,
        frame: null,
      })!;
      const chat = withCard(width).chat;
      expect(chat.left).toBeGreaterThanOrEqual(20);
      expect(chat.width).toBeGreaterThanOrEqual(640);
      expect(card.x - chat.left - chat.width).toBeGreaterThanOrEqual(32);
    }
  });
});
