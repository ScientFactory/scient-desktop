import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { CodeFontPreview, TerminalFontPreview } from "./SettingsFontPreviews";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

// The previews show sample terminal output and a code diff: both read left to right in a Hebrew
// interface. Right to left, the terminal canvas drew its text off its left edge, and the diff put
// its line numbers on the right.
it("lays the terminal font preview out left to right in a right-to-left interface", async () => {
  using _direction = interfaceDirection("rtl");
  await using screen = await render(<TerminalFontPreview family="monospace" size={13} />);
  const preview = screen.getByLabelText("Terminal font preview").element();
  expect(getComputedStyle(preview).direction).toBe("ltr");
});

it("lays the code font preview out left to right in a right-to-left interface", async () => {
  using _direction = interfaceDirection("rtl");
  await using screen = await render(
    <div data-testid="code-preview">
      <CodeFontPreview />
    </div>,
  );
  const host = await vi.waitFor(
    () => {
      const element = [
        ...screen.getByTestId("code-preview").element().querySelectorAll("div"),
      ].find((candidate) => candidate.shadowRoot);
      if (!element) throw new Error("The diff preview has not rendered yet");
      return element;
    },
    { timeout: 10_000 },
  );
  expect(getComputedStyle(host).direction).toBe("ltr");
  const lineNumber = await vi.waitFor(() => {
    const element = host.shadowRoot!.querySelector("[data-column-number]");
    if (!element) throw new Error("The diff preview has no line numbers yet");
    return element;
  });
  const number = lineNumber.getBoundingClientRect();
  const box = host.getBoundingClientRect();
  expect(number.left + number.width / 2).toBeLessThan(box.left + box.width / 2);
});
