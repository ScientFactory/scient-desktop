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
      row.treatment.answer === "visible" &&
      row.treatment.sidebar === (process.env.TRIAL === "sidebar" ? "hidden" : "visible") &&
      (!["transitions", "animation", "outside", "upstream"].includes(process.env.TRIAL) ||
        row.treatment.transition === "none") &&
      (!["transitions", "animation", "answer", "timeline", "upstream"].includes(
        process.env.TRIAL,
      ) ||
        row.treatment.answerTransition === "none") &&
      (!["animation", "keyframes"].includes(process.env.TRIAL) ||
        row.treatment.play === "paused") &&
      (row.mode.kind !== "trace" || row.motion != null) &&
      (row.mode.kind === "trace" || row.gesture?.intervals > 0),
  )
)
  throw Error("Check the actual answer heights and wheel travel in " + out);
