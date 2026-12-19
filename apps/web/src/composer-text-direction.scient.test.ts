import { getSchemaByResolvedExtensions, resolveExtensions } from "@tiptap/core";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDocJson,
  ComposerBlockExtensions,
  ComposerCodeBlockExtension,
  ComposerCodeExtension,
  ComposerListExtensions,
} from "@t3tools/client-runtime/composer-editor/rich-text-doc";
import { composerTextDirections } from "./scient/bidi/composerTextDirections";

const schema = getSchemaByResolvedExtensions(
  resolveExtensions([
    StarterKit.configure({
      blockquote: false,
      bulletList: false,
      codeBlock: false,
      heading: false,
      horizontalRule: false,
      listItem: false,
      orderedList: false,
      code: false,
    }),
    ComposerCodeExtension,
    ComposerCodeBlockExtension,
    ...ComposerListExtensions,
    ...ComposerBlockExtensions,
  ]),
);

function doc(value: string) {
  return ProseMirrorNode.fromJSON(
    schema,
    buildDocJson(value, (name) => ({ label: name, description: null })),
  );
}

describe("Scient composer text directions", () => {
  it("resolves ambiguous paragraphs against the whole draft and a list as one block", () => {
    expect(
      composerTextDirections(
        doc(
          `${"זהו מסמך עברי ארוך וברור מאוד ".repeat(4)}\nabcd אב\nabcdefghij א\n- Standard deviation and confidence interval\n- Review the complete report שלום`,
        ),
      ).blocks,
    ).toEqual(["rtl", "rtl", "ltr", "ltr"]);
  });

  it("does not reuse cached directions across preference changes", () => {
    const draft = doc("Hello שלום\n```\nconst value = true;\n```");
    expect(composerTextDirections(draft, "rtl").blocks).toEqual(["rtl", "ltr"]);
    expect(composerTextDirections(draft, "ltr").blocks).toEqual(["ltr", "ltr"]);
    expect(composerTextDirections(draft, "auto").blocks).toEqual(["ltr", "ltr"]);
    expect(composerTextDirections(draft, "rtl").blocks).toEqual(["rtl", "ltr"]);
  });
});
