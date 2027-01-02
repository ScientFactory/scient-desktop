import { readFileSync, writeFileSync } from "node:fs";
const [, , path, out] = process.argv;
const rows = readFileSync(path, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const sizes = rows.flatMap((row) => row.heights.map((h) => h.content)).sort((a, b) => a - b);
const medianContent =
  (sizes[Math.floor((sizes.length - 1) / 2)] + sizes[Math.floor(sizes.length / 2)]) / 2;
writeFileSync(out, JSON.stringify({ rows, medianContent }, null, 2));
if (
  rows.length !== 5 ||
  rows.filter((row) => row.mode.kind === "trace").length !== 1 ||
  !rows.every(
    (row) =>
      Math.abs(row.travelled - 6000) <= 24 &&
      row.heights.length > 0 &&
      row.heights.every((h) => !h.empty && h.content > 0) &&
      row.treatment.variant === process.env.TRIAL &&
      row.treatment.hideScrollbars === !["visible", "upstream"].includes(process.env.TRIAL) &&
      row.treatment.answer === "visible" &&
      row.treatment.sidebar === "visible" &&
      {
        visible: row.treatment.gutter > 0,
        upstream: row.treatment.gutter > 0,
        nomask: !row.treatment.masked,
        opaque: row.treatment.masked,
        solid: row.treatment.background === "rgb(255, 255, 255)",
        animation: row.treatment.play === "paused" && row.treatment.transition === "none",
        timeline: row.treatment.promotedList > 0,
        canvas: row.treatment.promotedCanvas > 0,
        composer: row.treatment.promotedComposer > 0,
        rail: row.treatment.promotedStrips > 0,
        normal: true,
        reference: true,
      }[process.env.TRIAL] &&
      (row.mode.kind !== "trace" || row.motion != null) &&
      (row.mode.kind === "trace" || row.gesture?.intervals > 0),
  )
)
  throw Error("Check the actual answer heights and wheel travel in " + out);
