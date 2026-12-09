import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { act, render } from "../../../test/render";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock";

const failures = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock(import("./markdownActionFailure"), () => ({
  reportMarkdownActionFailure: failures.report,
}));

function clipboardValue(value: unknown) {
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });
  return {
    [Symbol.dispose]() {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    },
  };
}

describe("canonical code copy selection and lifetime", () => {
  it.each([true, false])(
    "preserves a backward rendered-code selection when execCommand returns %s",
    async (accepted) => {
      const code = "alpha βeta gamma\n  delta\tomega  \n";
      failures.report.mockClear();
      await using screen = await render(
        <MarkdownCodeBlock
          code={code}
          language="text"
          fenceTitle={null}
          theme="light"
          isStreaming={false}
        >
          <div className="chat-markdown-shiki">
            <pre>
              <code>{code}</code>
            </pre>
          </div>
        </MarkdownCodeBlock>,
        // The canonical block has no links or route dependencies.
        { router: false },
      );
      using _clipboard = clipboardValue(undefined);
      await vi.waitFor(() =>
        expect(screen.container.querySelector(".chat-markdown-shiki code")).not.toBeNull(),
      );
      const body = screen.container.querySelector(".chat-markdown-shiki code")!;
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode()!;
      expect(first.textContent!.length).toBeGreaterThan(6);
      const selection = document.getSelection()!;
      selection.setBaseAndExtent(first, 6, first, 2);
      using _cleanup = { [Symbol.dispose]: () => selection.removeAllRanges() };
      const selected = selection.toString();
      expect(selected.length).toBe(4);
      let copied: string | null = null;
      using exec = vi.spyOn(document, "execCommand").mockImplementation(() => {
        const temporary = document.activeElement as HTMLTextAreaElement;
        copied = temporary.value.slice(temporary.selectionStart, temporary.selectionEnd);
        return accepted;
      });
      // Native click dispatch activates Copy without a pointer-down that discards the test selection.
      await act(() =>
        screen.container.querySelector<HTMLButtonElement>('[aria-label="Copy code"]')!.click(),
      );
      expect(exec).toHaveBeenCalledExactlyOnceWith("copy");
      // Copy leaves out the fence's closing newline.
      expect(copied).toBe(code.slice(0, -1));
      expect(selection.toString()).toBe(selected);
      expect([
        selection.anchorNode,
        selection.anchorOffset,
        selection.focusNode,
        selection.focusOffset,
      ]).toEqual([first, 6, first, 2]);
      expect(screen.container.querySelector('[aria-label="Copied"]') !== null).toBe(accepted);
      expect(failures.report).toHaveBeenCalledTimes(accepted ? 0 : 1);
    },
  );
});
