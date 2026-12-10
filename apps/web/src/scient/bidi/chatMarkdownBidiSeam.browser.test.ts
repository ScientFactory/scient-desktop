import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { render } from "../../../test/render";
import { describe, expect, it } from "vite-plus/test";

import { wordsHast } from "~/markdown/wordsHast";

/** Chat's Words pipeline, with Scient's direction for a right-to-left message. */
function renderChatPipeline(markdown: string, escapeHtml: boolean) {
  return toJsxRuntime(
    wordsHast(markdown, {
      math: true,
      breaks: false,
      escapeHtml,
      insights: false,
      extensions: {},
      scient: { math: true, contentDirection: "rtl", requestedContentDirection: "auto" },
    }),
    { Fragment, jsx, jsxs },
  );
}

/** A user message: raw HTML stays literal. */
const renderUserPipeline = (markdown: string) => renderChatPipeline(markdown, true);
/** An assistant message: raw HTML is parsed and sanitized. */
const renderAssistantPipeline = (markdown: string) => renderChatPipeline(markdown, false);

describe("ChatMarkdown BiDi seam", () => {
  it("keeps raw parsing and sanitizing confined to messages that opt into HTML", async () => {
    const source = '<b>bold</b> <span onclick="x()">click</span>';
    await using literal = await render(renderUserPipeline(source), { router: false });
    expect(literal.container.querySelector("b")).toBeNull();
    expect(literal.container.textContent).toContain("<b>bold</b>");
    await using parsed = await render(renderAssistantPipeline(source), { router: false });
    expect(parsed.container.querySelector("b")?.textContent).toBe("bold");
    expect(parsed.container.innerHTML).not.toContain("onclick");
  });
});

describe("assistant Markdown plus Scient BiDi", () => {
  it("sanitizes executable HTML before applying direction", async () => {
    await using screen = await render(
      renderAssistantPipeline(
        [
          "התשובה כאן",
          "",
          '<script>globalThis.__scientXss = 1</script><img src="x" onerror="globalThis.__scientXss = 2">',
        ].join("\n"),
      ),
      { router: false },
    );
    const html = screen.container.innerHTML;

    expect(html).toContain('dir="rtl"');
    expect(html).toContain("התשובה כאן");
    // Words escapes the script as GFM's tag filter does; it is text, never an element.
    expect(html).not.toMatch(/<script(?:\s|>)/i);
    expect(html).not.toContain("onerror=");
    expect(html).not.toContain("globalThis.__scientXss = 2");
    expect((globalThis as { __scientXss?: unknown }).__scientXss).toBeUndefined();
  });
});
