import { File } from "@pierre/diffs";
import { Editor, type EditorOptions } from "@pierre/diffs/edit";
import { expect, vi } from "vite-plus/test";

type FileEditor = Editor<"file", undefined, undefined>;

/** Mounts a plain file and attaches a new editor to it, for one test. */
export async function attach(
  contents: string,
  options: EditorOptions<"file", undefined, undefined> = {},
  editStateKey?: string,
) {
  const host = document.createElement("div");
  host.style.cssText = "width:640px;height:320px;overflow:auto";
  document.body.append(host);
  const file = new File<undefined>({ disableFileHeader: true, useTokenTransformer: true });
  file.render({ file: { name: "source.md", contents }, containerWrapper: host });
  await file.prepareForEditing();
  const editor: FileEditor = new Editor("file", options, editStateKey);
  editor.edit(file);
  await vi.waitFor(() => expect(contentElement(host)).toBeTruthy());
  return {
    host,
    editor,
    content: () => contentElement(host)!,
    detach() {
      editor.cleanUp();
      file.cleanUp();
      host.remove();
    },
  };
}

function contentElement(host: HTMLElement) {
  return host
    .querySelector("diffs-container")
    ?.shadowRoot?.querySelector<HTMLElement>('[data-content][contenteditable="true"]');
}

export const insert = (editor: FileEditor, line: number, character: number, newText: string) =>
  editor.applyEdits([{ range: { start: { line, character }, end: { line, character } }, newText }]);
