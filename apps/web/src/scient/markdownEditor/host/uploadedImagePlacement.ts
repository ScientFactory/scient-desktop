import { scientMarkdownSchema, scientMarkdownSerializer } from "../prosemirror/schema";
import type { ScientMarkdownEditorView, ScientMarkdownUploadedImage } from "../prosemirror/view";

/**
 * An image that uploaded but lost its place (its text was replaced, or its view was hidden for
 * good or closed). The writer chooses: insert it, or copy its Markdown and paste it.
 */
export interface UploadedImagePlacement {
  /** The image as Markdown, linked as the upload gave it (relative to the document). */
  readonly markdown: string;
  /** Whether `insert` would put it in now. */
  readonly canInsert: () => boolean;
  /** Whether its document has a Rendered view, shown or not, that could take it later. */
  readonly renderedOpen: () => boolean;
  /**
   * Puts it at the caret of a shown, writable Rendered view of the same open document. False
   * when there is none (the document closed, Source is shown, it is read-only, refused input
   * waits, or an input method is composing): nothing changes then.
   */
  readonly insert: () => boolean;
}

// Rendered views open on each document, newest last; a closed document has none.
const renderedEditors = new Map<string, ScientMarkdownEditorView[]>();

/** Lists a Rendered view under its open document's identity until the returned call. */
export function registerRenderedEditor(
  documentId: string,
  controller: ScientMarkdownEditorView,
): () => void {
  renderedEditors.set(documentId, [...(renderedEditors.get(documentId) ?? []), controller]);
  return () => {
    const rest = (renderedEditors.get(documentId) ?? []).filter((entry) => entry !== controller);
    if (rest.length > 0) renderedEditors.set(documentId, rest);
    else renderedEditors.delete(documentId);
  };
}

function insertionTarget(documentId: string): ScientMarkdownEditorView | null {
  const editors = renderedEditors.get(documentId) ?? [];
  for (let index = editors.length - 1; index >= 0; index -= 1) {
    const editor = editors[index]!;
    if (
      editor.view?.editable === true &&
      editor.isActive &&
      !editor.isComposing() &&
      editor.session.pendingWriteback === null
    )
      return editor;
  }
  return null;
}

export function uploadedImageMarkdown(uploaded: ScientMarkdownUploadedImage): string {
  const { image, paragraph } = scientMarkdownSchema.nodes;
  const node = image?.create({
    src: uploaded.src,
    alt: uploaded.alt,
    title: uploaded.title ?? null,
  });
  if (!node || !paragraph) throw new Error("The Markdown schema has no image.");
  const document = scientMarkdownSchema.topNodeType.create(null, paragraph.create(null, node));
  return scientMarkdownSerializer.serialize(document).trim();
}

/** The choices for an image whose place is gone, in the document `documentId` names. */
export function uploadedImagePlacement(
  documentId: string,
  uploaded: ScientMarkdownUploadedImage,
): UploadedImagePlacement {
  return {
    markdown: uploadedImageMarkdown(uploaded),
    canInsert: () => insertionTarget(documentId) !== null,
    renderedOpen: () => renderedEditors.has(documentId),
    insert: () => insertionTarget(documentId)?.insertUploadedImage(uploaded) ?? false,
  };
}
