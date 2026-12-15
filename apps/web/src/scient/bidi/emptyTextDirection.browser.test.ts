// Text with no letters yet (an empty draft or document) starts on the interface's reading side,
// and the empty document's hint speaks the interface language.
import { getMessages, mSource } from "gt-react";
import { getSchema } from "@tiptap/core";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { expect, it } from "vite-plus/test";

import { act, render } from "../../../test/render";
import type { MessageResolver } from "../../i18n/messages";
import { ScientMarkdownEditorView } from "../markdownEditor/prosemirror/view";
import "../markdownEditor/scient-markdown-editor.css";
import { composerTextDirections } from "./composerTextDirections";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

/** Mounts an empty document in writing mode until disposed. */
async function emptyDocument(messages: MessageResolver = mSource) {
  const editor = new ScientMarkdownEditorView({
    messages: () => messages,
    source: "",
    revision: "r0",
    mode: "write",
    ariaLabel: "Document",
    onUserSourceChange: () => {},
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(() => editor.mount(host));
  return {
    dom: editor.view!.dom,
    [Symbol.dispose]() {
      editor.destroy();
      host.remove();
    },
  };
}

const composerSchema = getSchema([StarterKit]);

it.each(["ltr", "rtl"] as const)("starts an empty draft on the %s side", (direction) => {
  using _direction = interfaceDirection(direction);
  for (const text of ["", "123 ..."]) {
    const doc = ProseMirrorNode.fromJSON(composerSchema, {
      type: "doc",
      content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
    });
    expect(composerTextDirections(doc).blocks).toEqual([direction]);
  }
});

it.each(["ltr", "rtl"] as const)("starts an empty document on the %s side", async (direction) => {
  using _direction = interfaceDirection(direction);
  using document_ = await emptyDocument();
  expect(document_.dom.dir).toBe(direction);
});

it("shows the empty document's hint in the interface language", async () => {
  // GT's provider in Hebrew, as in the app; the editor's host hands it that language's messages.
  await using _hebrew = await render(null, { locale: "he" });
  using document_ = await emptyDocument(await getMessages());
  const paragraph = document_.dom.querySelector("p")!;
  expect(getComputedStyle(paragraph, "::before").content).toBe('"אפשר להתחיל לכתוב…"');
});
