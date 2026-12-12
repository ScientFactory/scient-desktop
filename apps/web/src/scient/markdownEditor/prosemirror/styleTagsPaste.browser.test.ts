/**
 * Underline read from pasted HTML: a CSS underline becomes the underline mark, except on link
 * text, which other applications underline only for display.
 */
import { DOMParser, DOMSerializer } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { describe, expect, it } from "vite-plus/test";
import { scientMarkdownSchema, scientMarkdownSerializer } from "./schema";
import { ScientProseMirrorSession } from "./session";

function pasted(html: string): string {
  const host = document.createElement("div");
  host.innerHTML = html;
  return scientMarkdownSerializer.serialize(DOMParser.fromSchema(scientMarkdownSchema).parse(host));
}

const DOCS_UNDERLINE = "text-decoration:underline;-webkit-text-decoration-skip:none";

describe("pasted underline", () => {
  it("reads a CSS underline outside a link", () => {
    expect(pasted(`<p>See <span style="${DOCS_UNDERLINE}">this</span>.</p>`)).toBe(
      "See <u>this</u>.",
    );
  });

  it("drops the display underline of a link, as Google Docs writes it", () => {
    const html = `<p>See <a href="https://e.com"><span style="${DOCS_UNDERLINE}">the guide</span></a>.</p>`;
    expect(pasted(html)).toBe("See [the guide](https://e.com).");
  });

  it("drops a CSS underline set on the link itself", () => {
    const html = `<p><a href="https://e.com" style="text-decoration:underline">the guide</a></p>`;
    expect(pasted(html)).toBe("[the guide](https://e.com)");
  });

  it("keeps an explicit u tag, inside a link too", () => {
    expect(pasted(`<p><u>a</u> <a href="https://e.com"><u>b</u></a></p>`)).toBe(
      "<u>a</u> [<u>b</u>](https://e.com)",
    );
  });

  it("keeps the paragraph of an underlined block element", () => {
    expect(pasted(`<p style="text-decoration:underline">a</p><p>b</p>`)).toBe("<u>a</u>\n\nb");
  });

  it("keeps a link underlined by hand through a copy and paste inside Scient", () => {
    const { doc } = new ScientProseMirrorSession({
      source: "[<u>the guide</u>](https://e.com)\n",
      revision: "r0",
    }).state;
    // The HTML ProseMirror puts on the clipboard comes from the schema's toDOM.
    const html = document.createElement("div");
    html.append(DOMSerializer.fromSchema(scientMarkdownSchema).serializeFragment(doc.content));
    const host = document.createElement("div");
    document.body.append(host);
    using _host = { [Symbol.dispose]: () => host.remove() };
    const view = new EditorView(host, {
      state: EditorState.create({ schema: scientMarkdownSchema }),
    });
    using _editor = { [Symbol.dispose]: () => view.destroy() };
    const data = new DataTransfer();
    data.setData("text/html", html.innerHTML);
    data.setData("text/plain", "the guide");
    view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    const marks: string[] = [];
    view.state.doc.descendants((node) => {
      if (node.isText) marks.push(...node.marks.map((mark) => mark.type.name));
    });
    expect(html.innerHTML).toContain("<u>the guide</u>");
    expect(marks.sort()).toEqual(["link", "underline"]);
  });
});
