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
const resolve = (width: number, player: ChatCanvasPreview | null = preview, height = 900) =>
  resolveChatCanvasLayout({
    container: {
      width,
      height,
    },
    preview: player,
    composerHeight: 180,
  });
const expectClear = (result: ReturnType<typeof resolve>) => {
  const frame = result.frame!;
  const chat = result.chat;
  expect(frame.x + frame.width <= chat.left - 12 || frame.x >= chat.left + chat.width + 12).toBe(
    true,
  );
};
// Scient's compact chat lane (padding 20 instead of upstream's 48) moves these boundaries;
// the upstream cases they replace are marked in chatCanvasLayout.test.ts.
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

  it("lets a dragged player float over the chat once no readable lane fits beside it", () => {
    const centered = resolve(1344, null).chat;
    // While a readable lane fits on its left, the chat moves aside.
    for (const x of [1000, 800, 672]) {
      const result = resolve(1344, { ...preview, position: { x, y: 500 } });
      expect(result.frame!.x).toBe(x);
      expect(result.overlapsChat).toBe(false);
      expect(result.chat.left).toBeLessThanOrEqual(centered.left);
      expect(result.chat.width).toBeGreaterThanOrEqual(640);
      expectClear(result);
    }
    // Past that, the player goes where it is dragged, over the chat, which stays put.
    for (const x of [600, 400, 12]) {
      const result = resolve(1344, { ...preview, position: { x, y: 100 } });
      expect(result.frame!.x).toBe(x);
      expect(result.overlapsChat).toBe(true);
      expect(result.chat).toEqual(centered);
    }
    expect(resolve(1344, { ...preview, position: { x: -100, y: 100 } }).frame!.x).toBe(12);
    // Over the chat, it still stays clear of the composer.
    const low = resolve(1344, { ...preview, position: { x: 400, y: 800 } }).frame!;
    expect(low.y + low.height).toBeLessThanOrEqual(900 - 180);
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
