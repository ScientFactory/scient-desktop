import { createCanvas, loadImage } from "@napi-rs/canvas";
import { expect, it } from "@effect/vitest";

import { shrinkJournalCover } from "./JournalCoverImage.ts";
import { COVER_HEIGHT } from "./JournalCoverImageWorker.ts";

function cover(width: number, height: number, type: "image/png" | "image/jpeg" = "image/png") {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#1769aa";
  context.fillRect(0, 0, width, height);
  return type === "image/png" ? canvas.toBuffer("image/png") : canvas.toBuffer("image/jpeg");
}

it("shrinks a cover to a JPEG of card height with its proportions", async () => {
  for (const type of ["image/png", "image/jpeg"] as const) {
    const output = await shrinkJournalCover(cover(600, 800, type));
    expect(output?.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    const image = await loadImage(output!);
    expect(image.height).toBe(COVER_HEIGHT);
    expect(image.width).toBe(180);
  }
});

it("refuses unknown formats, truncated images and oversized declared dimensions", async () => {
  const png = cover(32, 32);
  expect(await shrinkJournalCover(Buffer.from("<html>Not found</html>"))).toBeNull();
  expect(await shrinkJournalCover(png.subarray(0, 40))).toBeNull();
  const oversized = Buffer.from(png);
  oversized.writeUInt32BE(100_000, 16);
  oversized.writeUInt32BE(100_000, 20);
  expect(await shrinkJournalCover(oversized)).toBeNull();
  // A decoder fault leaves later covers working.
  expect(await shrinkJournalCover(png)).not.toBeNull();
});
