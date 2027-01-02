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
      row.treatment.hideScrollbars &&
      row.treatment.masked === !["bare", "nomask"].includes(process.env.TRIAL) &&
      row.treatment.answer === "visible" &&
      row.treatment.sidebar === "visible" &&
      {
        upstreamall:true,extra:true,deep:true,all:true,buttons:true,prose:true,both:true,wide: row.treatment.width === 1516,
        narrow: row.treatment.width === 1508,
        bare: !row.treatment.masked,
        nomask: !row.treatment.masked,
        grain: !row.treatment.insetTexture && !row.treatment.bodyTexture,
        canvas: row.treatment.promotedCanvas > 0,
        inset: row.treatment.promotedInset > 0,
        contain: row.treatment.containment === "paint",
        upstream: !row.treatment.insetTexture && !row.treatment.bodyTexture,
        body: !row.treatment.bodyTexture && row.treatment.insetTexture,
        card: row.treatment.bodyTexture && !row.treatment.insetTexture,
        sidebar: row.treatment.sidebarTextures===0 && row.treatment.bodyTexture && row.treatment.insetTexture,
        tile: row.treatment.bodyTile && row.treatment.insetTile,
        tilecard: !row.treatment.bodyTile && row.treatment.insetTile,
        normal: row.treatment.bodyTexture && row.treatment.insetTexture,
        reference: true,
      }[process.env.TRIAL] &&
      (row.mode.kind !== "trace" || row.motion != null) &&
      (row.mode.kind === "trace" || row.gesture?.intervals > 0),
  )
)
  throw Error("Check the actual answer heights and wheel travel in " + out);
