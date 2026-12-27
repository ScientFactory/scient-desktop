import { createCanvas } from "@napi-rs/canvas";
import { expect, it } from "@effect/vitest";

import { shrinkJournalCover } from "./JournalCoverImage.ts";

function cover(width: number, height: number, type: "image/png" | "image/jpeg" = "image/png") {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#1769aa";
  context.fillRect(0, 0, width, height);
  return type === "image/png" ? canvas.toBuffer("image/png") : canvas.toBuffer("image/jpeg");
}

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
