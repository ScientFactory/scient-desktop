import { mSource } from "gt-react";
import { userEvent } from "vitest/browser";
import { shouldTypeToFocusComposer } from "~/components/chat/composerFocusRedirect";
import { createWorkspaceFocusController, workspaceAreaProps } from "~/lib/workspaceFocus";
import { render } from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";

import { ScientMarkdownDocument } from "./ScientMarkdownDocument";
import { ScientMarkdownEditorView } from "./prosemirror/view";

describe("ScientMarkdownDocument", () => {
  it("pages read-only Markdown with Space and Shift+Space and keeps spaces editable in write mode", async () => {
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "# Notes\n\n" + "A paragraph.\n\n".repeat(80),
      revision: "sha256:notes",
      mode: "read",
      ariaLabel: "Notes",
      onUserSourceChange: vi.fn(),
    });
    using _controller = { [Symbol.dispose]: () => controller.destroy() };
    const surface = (mode: "read" | "write") => (
      <div {...workspaceAreaProps("panel", 1)} style={{ display: "flex", height: 300 }}>
        <ScientMarkdownDocument controller={controller} mode={mode} />
      </div>
    );
    await using screen = await render(surface("read"), { router: false });
    const scroller = screen.container.querySelector<HTMLElement>(
      ".scient-markdown-document-shell",
    )!;
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    const redirected: string[] = [];
    const redirect = (event: KeyboardEvent) => {
      if (!shouldTypeToFocusComposer(event)) return;
      event.preventDefault();
      redirected.push(event.key);
    };
    window.addEventListener("keydown", redirect, true);
    using _redirect = {
      [Symbol.dispose]: () => window.removeEventListener("keydown", redirect, true),
    };

    await screen.getByRole("heading", { name: "Notes" }).click();
    const page = async (keys: string) => {
      const settled = new Promise((resolve) =>
        scroller.addEventListener("scrollend", resolve, { once: true }),
      );
      await userEvent.keyboard(keys);
      expect(redirected).toEqual([]);
      await settled;
    };
    await page(" ");
    expect(scroller.scrollTop).toBeGreaterThan(0);
    await page("{Shift>} {/Shift}");
    expect(scroller.scrollTop).toBe(0);
    await userEvent.keyboard("a");
    expect(redirected).toEqual(["a"]);

    const focus = createWorkspaceFocusController(document);
    using _focus = { [Symbol.dispose]: focus.dispose };
    scroller.blur();
    focus.focus("panel", false);
    expect(document.activeElement).toBe(scroller);
    scroller.blur();
    focus.request({ area: "panel", selector: "[data-file-content-focus]" });
    await vi.waitFor(() => expect(document.activeElement).toBe(scroller));

    await screen.rerender(surface("write"));
    await userEvent.keyboard("x y");
    expect(screen.container.querySelector("h1")?.textContent).toContain("x y");
    expect(redirected).toEqual(["a"]);
  });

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
