import { expect, it } from "vite-plus/test";
import { updateMarkdownSourceLedger } from "./incrementalLedger.ts";
import { dollarLookaheadOf } from "./ledgerWindow.ts";
import { applyMarkdownSourcePatches, createMarkdownSourceLedger } from "./sourceLedger.ts";

it("edits a paragraph in a document with 2,000 footnotes", async ({ bench }) => {
  const notes = Array.from({ length: 2000 }, (_, index) => `[^n${index}]: Note ${index}.\n`);
  const body = Array.from({ length: 200 }, (_, index) => `Para ${index} cites [^n${index}].\n`);
  const source = `${body.join("\n")}\n${notes.join("\n")}`;
  const ledger = createMarkdownSourceLedger(source);
  const offset = source.indexOf("Para 100 ");
  const patches = [{ start: offset, end: offset, replacement: "New " }];
  const next = applyMarkdownSourcePatches(source, patches);
  const result = await bench("update with one local citation", { async: false }, () => {
    if (updateMarkdownSourceLedger(ledger, patches, next).status !== "incremental") {
      throw new Error("Expected a local update.");
    }
  }).run({ iterations: 12, warmup: false, time: 0 });
  expect(result.latency.max).toBeLessThan(50);
});

it("scans dollar runs on two long lines", async ({ bench }) => {
  const line = "Cost $x$ and $$y$$ or $ alone ".repeat(40_000);
  const source = `${line}\n\n${line} $ open`;
  const result = await bench("dollar lookahead", { async: false }, () => {
    dollarLookaheadOf(source);
  }).run({ iterations: 5, warmup: false, time: 0 });
  expect(result.latency.max).toBeLessThan(500);
});
