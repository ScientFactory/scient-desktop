import { describe, expect, it } from "vite-plus/test";

import { isForkComposerCommand } from "@t3tools/shared/composerTrigger";

describe("isForkComposerCommand", () => {
  it("recognizes a standalone /fork command", () => {
    expect(isForkComposerCommand(" /FoRk ")).toBe(true);
  });

  it("does not consume a message that starts with /fork", () => {
    expect(isForkComposerCommand("/fork explain this")).toBe(false);
  });
});
