import { mSource } from "gt-react";
import { render } from "../../../test/render";

import { describe, expect, it } from "vite-plus/test";
import "../../index.css";
import "../markdownEditor/scient-markdown-editor.css";

import ChatMarkdown from "../../components/ChatMarkdown";
import { ScientMarkdownEditorView } from "../markdownEditor/prosemirror/view";

const SOURCE = "# Title\n\nPlain **bold** text.\n";

function documentElement(source: string): HTMLElement & Disposable {
  const view = new ScientMarkdownEditorView({
    messages: () => mSource,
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

  it("gives document headings their own sizes and leaves chat headings as they were", async () => {
    const headings = "# One\n\nText\n\n## Two\n\nText\n\n### Three\n\nText\n\n#### Four\n";
    await using screen = await render(<ChatMarkdown cwd={undefined} text={headings} />, {
      router: false,
    });
    using doc = documentElement(headings);
    const rem = px(getComputedStyle(document.documentElement).fontSize);
    const size = (root: Element, tag: string) =>
      Math.round((px(getComputedStyle(root.querySelector(tag)!).fontSize) / rem) * 1000) / 1000;
    const chat = screen.container.querySelector(".chat-markdown")!;

    expect([size(doc, "h1"), size(doc, "h2"), size(doc, "h3"), size(doc, "h4")]).toEqual([
      1.6, 1.3, 1.1, 1,
    ]);
    expect([size(chat, "h1"), size(chat, "h2"), size(chat, "h3")]).toEqual([1.28, 1.155, 1.03]);
    const h2 = getComputedStyle(doc.querySelector("h2")!);
    expect([h2.fontWeight, px(h2.marginTop) / rem, px(h2.marginBottom) / rem]).toEqual([
      "650",
      1.9,
      0.55,
    ]);
  });

  it("sets tables and inline code at 0.875rem in chat and documents", async () => {
    const source = "Run `fit.py`.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n";
    await using screen = await render(<ChatMarkdown cwd={undefined} text={source} />, {
      router: false,
    });
    using doc = documentElement(source);
    const rem = px(getComputedStyle(document.documentElement).fontSize);
    const chat = screen.container.querySelector(".chat-markdown")!;
    for (const root of [chat, doc]) {
      for (const selector of [":not(pre) > code", "table"]) {
        expect(px(getComputedStyle(root.querySelector(selector)!).fontSize) / rem).toBeCloseTo(
          0.875,
          3,
        );
      }
    }
  });

  // Notebook text cells take the editor's table, code and nested-list layout; chat replies keep
  // their own: Copy table on a row below the table, chat's code padding, nested list spacing.
  it("keeps chat tables, code blocks and nested lists as they were", async () => {
    const source =
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```javascript\nconst a = 1;\nconst b = 2;\n```\n\n- One\n  - Inner\n- Two\n";
    await using screen = await render(<ChatMarkdown cwd={undefined} text={source} />, {
      router: false,
    });
    const rem = px(getComputedStyle(document.documentElement).fontSize);
    const chat = screen.container.querySelector(".chat-markdown")!;
    const table = chat.querySelector<HTMLElement>(".chat-markdown-table-container")!;
    const scroller = table.firstElementChild!.getBoundingClientRect();
    const copyRow = table.lastElementChild as HTMLElement;
    expect([getComputedStyle(table).paddingTop, getComputedStyle(table).paddingBottom]).toEqual([
      "0px",
      "0px",
    ]);
    expect(getComputedStyle(copyRow).position).toBe("static");
    expect(getComputedStyle(copyRow).opacity).toBe("1");
    expect(copyRow.getBoundingClientRect().top).toBeGreaterThanOrEqual(scroller.bottom);
    expect(
      getComputedStyle(table.querySelector("[data-slot='scroll-area-viewport']")!).paddingBottom,
    ).toBe("10px");

    const pre = getComputedStyle(chat.querySelector(".chat-markdown-codeblock pre")!);
    expect([px(pre.paddingTop) / rem, px(pre.paddingBottom) / rem]).toEqual([0.8, 0.8]);
    expect(pre.lineHeight).not.toBe(`${px(pre.fontSize) * 1.55}px`);

    const inner = getComputedStyle(chat.querySelector("li > ul")!);
    expect([px(inner.marginTop) / rem, px(inner.marginBottom) / rem]).toEqual([0.65, 0.65]);
  });

  it("draws inline code and quotes in documents as chat does", async () => {
    const source = "Run `fit.py`.\n\n> A quote.\n";
    await using screen = await render(<ChatMarkdown cwd={undefined} text={source} />, {
      router: false,
    });
    using doc = documentElement(source);
    const chat = screen.container.querySelector(".chat-markdown")!;
    const look = (root: Element, selector: string, properties: readonly string[]) => {
      const style = getComputedStyle(root.querySelector(selector)!);
      return properties.map((property) => {
        const value = style.getPropertyValue(property);
        return property.includes("color") ? painted(value) : value;
      });
    };
    const code = [
      "background-color",
      "border-top-color",
      "border-radius",
      "padding-left",
      "color",
    ] as const;
    const quote = ["color", "border-inline-start-color", "border-inline-start-width"] as const;
    expect(look(doc, ":not(pre) > code", code)).toEqual(look(chat, ":not(pre) > code", code));
    expect(look(doc, "blockquote", quote)).toEqual(look(chat, "blockquote", quote));
  });

  it("scales the body with the front-matter font size", () => {
    using plain = documentElement(SOURCE);
    using large = documentElement(`---\nfontsize: 12pt\n---\n\n${SOURCE}`);
    expect(large.getAttribute("data-scient-font-size")).toBe("12pt");
    for (const target of [large, large.querySelector("h1")!]) {
      const base = target === large ? plain : plain.querySelector("h1")!;
      expect(px(getComputedStyle(target).fontSize)).toBeCloseTo(
        px(getComputedStyle(base).fontSize) * 1.2,
        1,
      );
    }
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

  it("keeps space above a later H1 but none above the title, even after front matter", () => {
    using doc = documentElement("# Title\n\nText\n\n# Results\n\nMore\n");
    using yaml = documentElement("---\nfontsize: 11pt\n---\n\n# Title\n\nText\n");
    using toml = documentElement('+++\ntitle = "T"\n+++\n\n# Title\n\nText\n');
    const rem = px(getComputedStyle(document.documentElement).fontSize);
    const top = (element: Element) => px(getComputedStyle(element).marginTop) / rem;
    const [title, results] = Array.from(doc.querySelectorAll("h1"));
    expect(top(title!)).toBe(0);
    expect(top(results!)).toBeGreaterThanOrEqual(1.9);
    expect(top(yaml.querySelector("h1")!)).toBe(0);
    expect(top(toml.querySelector("h1")!)).toBe(0);
  });
});
