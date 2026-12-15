import { mSource } from "gt-react";
import { render } from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";

import { ScientMarkdownDocument } from "./ScientMarkdownDocument";
import { ScientMarkdownEditorView } from "./prosemirror/view";

describe("ScientMarkdownDocument", () => {
  it("leaves controller lifetime with the owning workspace", async () => {
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "# Before\n",
      revision: "sha256:before",
      mode: "write",
      ariaLabel: "Agent-edited document",
      onUserSourceChange: vi.fn(),
    });
    using _controller = { [Symbol.dispose]: () => controller.destroy() };
    using destroy = vi.spyOn(controller, "destroy");
    // The document is mounted directly by its workspace.
    await using screen = await render(
      <ScientMarkdownDocument controller={controller} mode="write" />,
      {
        router: false,
      },
    );
    await screen.unmount();
    expect(destroy).not.toHaveBeenCalled();
  });
});
