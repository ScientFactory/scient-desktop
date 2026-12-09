import { render as _fixtureRender, act } from "../../../test/render";
import { type ComponentProps } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { MarkdownFindContext } from "~/components/chat/markdownFindContext";
import { collectThreadFindRanges } from "~/components/chat/threadFindHighlights";
import { ScientRichFence } from "./ScientRichFence";

vi.mock("../diagrams/MermaidDiagramCard", () => ({
  MermaidDiagramCard: () => <div>Duplicated Alpha renderer chrome</div>,
}));

describe("scientific fences in thread find", () => {
  it("indexes Mermaid source once and reveals only its selected source", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = await _fixtureRender(null, { container: container, router: false });
    const props: ComponentProps<typeof ScientRichFence> = {
      kind: "mermaid",
      language: "mermaid",
      source: "Alpha source\nBeta",
      theme: "light",
      title: "Alpha title",
    };
    const render = (searching: boolean) => (
      <div data-timeline-row-id="row">
        <div data-thread-find-text>
          <MarkdownFindContext value={searching}>
            <ScientRichFence {...props} />
          </MarkdownFindContext>
        </div>
      </div>
    );
    try {
      await act(async () => await root.rerender(render(true)));
      const source = container.querySelector<HTMLPreElement>(
        "[data-scient-rich-fence-find-source]",
      )!;
      expect(source.hidden).toBe(true);
      expect(collectThreadFindRanges(container, "Alpha")).toHaveLength(1);
      await act(() => source.dispatchEvent(new Event("beforematch")));
      expect(source.hidden).toBe(false);
      expect(collectThreadFindRanges(container, "Alpha")).toHaveLength(1);
      await act(async () => await root.rerender(render(false)));
      expect(container.querySelector("[data-scient-rich-fence-find-source]")).toBeNull();
      expect(container.textContent).toBe("Duplicated Alpha renderer chrome");
    } finally {
      await act(async () => await root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
});
