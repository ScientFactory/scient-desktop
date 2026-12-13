import { render } from "../../../test/render";

import { describe, expect, it } from "vite-plus/test";
import "../../index.css";
import "../markdownEditor/scient-markdown-editor.css";

import ChatMarkdown from "../../components/ChatMarkdown";
import { ScientMarkdownEditorView } from "../markdownEditor/prosemirror/view";

const SOURCE = "Plain **bold** text.\n";

function documentElement(source: string): HTMLElement & Disposable {
  const view = new ScientMarkdownEditorView({
    source,
    revision: "r0",
    ariaLabel: "Document",
    mode: "write",
    onUserSourceChange: () => {},
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = view.mount(host).dom;
  return Object.assign(root, {
    [Symbol.dispose]: () => {
      view.destroy();
      host.remove();
    },
  });
}

function px(value: string): number {
  return Number.parseFloat(value);
}

/** The painted sRGB pixel, so `rgb()` and `oklab()` spellings of one colour compare equal. */
function painted(color: string): string {
  const context = document.createElement("canvas").getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  return Array.from(context.getImageData(0, 0, 1, 1).data).join(",");
}

describe("Markdown reading typography", () => {
  it("reads documents at the chat body size, colour, leading and bold weight", async () => {
    await using screen = await render(
      <ChatMarkdown cwd={undefined} text={SOURCE} className="scient-reply-prose" />,
      { router: false },
    );
    const chat = screen.container.querySelector<HTMLElement>(".chat-markdown")!;
    using doc = documentElement(SOURCE);

    const chatStyle = getComputedStyle(chat);
    const docStyle = getComputedStyle(doc);
    expect(docStyle.fontSize).toBe(chatStyle.fontSize);
    expect(docStyle.lineHeight).toBe(chatStyle.lineHeight);
    expect(px(docStyle.lineHeight) / px(docStyle.fontSize)).toBeCloseTo(1.55, 2);
    expect(painted(docStyle.color)).toBe(painted(chatStyle.color));
    expect(getComputedStyle(doc.querySelector("strong")!).fontWeight).toBe(
      getComputedStyle(chat.querySelector("strong")!).fontWeight,
    );
    expect(getComputedStyle(doc.querySelector("strong")!).fontWeight).toBe("650");
  });

  it("scales the body with the front-matter font size", () => {
    using plain = documentElement(SOURCE);
    using large = documentElement(`---\nfontsize: 12pt\n---\n\n${SOURCE}`);
    expect(large.getAttribute("data-scient-font-size")).toBe("12pt");
    expect(px(getComputedStyle(large).fontSize)).toBeCloseTo(
      px(getComputedStyle(plain).fontSize) * 1.2,
      1,
    );
  });

  it("leaves rich composer H4-H6 at their earlier size", () => {
    const composer = document.createElement("div");
    composer.className = "composer-tiptap";
    composer.innerHTML = "<h4>Four</h4><h5>Five</h5><h6>Six</h6>";
    document.body.append(composer);
    try {
      const rem = px(getComputedStyle(document.documentElement).fontSize);
      for (const heading of Array.from(composer.children)) {
        expect(px(getComputedStyle(heading).fontSize) / rem).toBeCloseTo(0.905, 3);
      }
    } finally {
      composer.remove();
    }
  });
});
