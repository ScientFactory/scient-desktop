import { getSchemaByResolvedExtensions, Node, resolveExtensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TaskList } from "@tiptap/extension-task-list";
import { describe, expect, it } from "vite-plus/test";

// The composer reads formulas through the app's installed finder.
import "./composer-markdown-math";
import {
  buildDocJson,
  ComposerBlockExtensions,
  ComposerCodeBlockExtension,
  ComposerCodeExtension,
  ComposerListExtensions,
  ComposerTaskItemExtension,
  serializeEditorDoc,
  skillChipReplacements,
} from "@t3tools/client-runtime/composer-editor/rich-text-doc";

function stubAtom(name: string, attrs: Record<string, { default: unknown }>) {
  return Node.create({
    name,
    group: "inline",
    inline: true,
    atom: true,
    addAttributes: () => attrs,
  });
}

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
      dropcursor: false,
      gapcursor: false,
      trailingNode: false,
      code: false,
    }),
    ComposerCodeExtension,
    stubAtom("composer-mention", { path: { default: "" }, source: { default: "" } }),
    stubAtom("composer-skill", {
      skillName: { default: "" },
      skillLabel: { default: "" },
      skillDescription: { default: null },
    }),
    stubAtom("composer-model", {
      instanceId: { default: "" },
      model: { default: "" },
      source: { default: "" },
    }),
    stubAtom("composer-citation", {
      citation: { default: null },
      source: { default: "" },
      citeKey: { default: "" },
    }),
    stubAtom("composer-context-reference", {
      kind: { default: "" },
      contextId: { default: "" },
      label: { default: "" },
      source: { default: "" },
    }),
    TaskList,
    ComposerTaskItemExtension,
    ComposerCodeBlockExtension,
    ...ComposerListExtensions,
    ...ComposerBlockExtensions,
  ]),
);

const known = (name: string) => ({ label: name, description: null });

describe("composer math source", () => {
  it("does not turn a formula's literal skill name into a chip after inventory refresh", () => {
    const source = "\\[\\text{use $browser then @README.md}\\]";
    const doc = schema.nodeFromJSON(buildDocJson(source, known));
    expect(skillChipReplacements(doc, known)).toEqual([]);
    expect(serializeEditorDoc(doc).value).toBe(source);
  });

  // regression: c01cf645c43 chat and composer math keep Scient's results in six edge cases
  it("round-trips a draft whose footnote holds a formula before the body's", () => {
    const source = "[^a]: $z$\n\n$a$ hi [^a] $b$";
    expect(serializeEditorDoc(schema.nodeFromJSON(buildDocJson(source, known))).value).toBe(source);
  });
});
