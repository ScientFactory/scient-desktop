import { expect, it } from "@effect/vitest";
import { Tool } from "effect/ai";
import { PreviewStandardToolkit, PreviewToolkit } from "./tools.ts";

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
