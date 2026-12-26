import { expect, it } from "@effect/vitest";
import * as Tool from "effect/ai/Tool";
import * as Schema from "effect/Schema";
import { PreviewStandardToolkit, PreviewToolkit } from "./tools.ts";

it("returns every field of each page action's result", () => {
  // Encoded as the toolkit encodes a handler's result before the agent sees it.
  const encode = Schema.encodeUnknownSync(
    Schema.toCodecJson(PreviewToolkit.tools.preview_act.successSchema),
  );
  for (const result of [
    { formats: { "text/plain": "a", "application/x-app": "{}" } },
    { formats: { "text/plain": "a" }, omitted: { "text/html": 300_000 } },
    { paste: "handled" },
    { paste: "inserted", as: "nodes" },
    { scrolled: { x: 0, y: 120 } },
    { dialog: { type: "alert", message: "Done", defaultValue: "" } },
    { selected: ["one"] },
    { observationWarning: "The page could not be read." },
    {
      selected: ["one"],
      observation: { url: "https://example.test/", title: "Form", accessibilityTree: "- main" },
      observationWarning: "The page was still working when it was read.",
    },
  ]) {
    expect(encode(result)).toEqual(result);
  }
});

it("explains when to use an already shared Chrome tab at the point of browser selection", () => {
  for (const toolkit of [PreviewStandardToolkit, PreviewToolkit]) {
    const guidance = Tool.getDescription(toolkit.tools.preview_status);
    expect(guidance).toContain("Scient tabs and profiles by default");
    expect(guidance).toContain("browser=chrome without asking again");
    expect(guidance).toContain("shared sign-in or tab");
    expect(guidance).toContain("preview_open(tabId)");
    expect(guidance).toContain("preview_open(url, profileId)");
  }
});
