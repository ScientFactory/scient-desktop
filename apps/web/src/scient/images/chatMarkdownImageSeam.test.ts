// oxlint-disable effecttsgo/node-builtin-import -- Static audit for the inherited chat-markdown seam.
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

const imageCardSource = NodeFS.readFileSync(
  new URL("./ScientInlineWorkspaceImage.tsx", import.meta.url),
  "utf8",
);

describe("ChatMarkdown workspace-image seam", () => {
  // regression: e34e687915 fix(chat): make rich media reliable and copyable
  it("uses authorized asset URLs and never executes SVG as document markup", () => {
    expect(imageCardSource).toContain("useAssetUrlState(props.threadRef.environmentId, resource)");
    expect(imageCardSource).toContain("<img");
    expect(imageCardSource).not.toContain("dangerouslySetInnerHTML");
    expect(imageCardSource).not.toContain("<iframe");
  });
});
