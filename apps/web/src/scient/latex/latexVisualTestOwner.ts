import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import {
  createLatexEditorSourceSnapshot,
  invertLatexSourcePatches,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
  type LatexEditorSourceSnapshot,
} from "./latexSourceEditPlan";

/** HappyDOM has no browser font pool; editor fixtures use a settled empty one. */
export function stubLatexReadingFonts() {
  const previous = Object.getOwnPropertyDescriptor(document, "fonts");
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      ready: Promise.resolve(),
      status: "loaded",
      [Symbol.iterator]: function* () {},
    }),
  });
  return () => {
    if (previous) Object.defineProperty(document, "fonts", previous);
    else Reflect.deleteProperty(document, "fonts");
  };
}

/**
 * A font pool whose math font is still loading. Paged layout waits for math fonts, so no page is
 * laid out until `release`: a test acts at a known point before layout rather than racing it.
 */
export function holdLatexReadingFonts() {
  const previous = Object.getOwnPropertyDescriptor(document, "fonts");
  let resolve = () => {};
  const loaded = new Promise<void>((done) => {
    resolve = done;
  });
  const face = { family: "KaTeX_Main", status: "loading", load: () => loaded };
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      ready: Promise.resolve(),
      status: "loading",
      [Symbol.iterator]: function* () {
        yield face;
      },
    }),
  });
  const release = () => {
    face.status = "loaded";
    resolve();
  };
  return {
    release,
    [Symbol.dispose]() {
      release();
      if (previous) Object.defineProperty(document, "fonts", previous);
      else Reflect.deleteProperty(document, "fonts");
    },
  };
}

export interface LatexVisualTestOwner {
  readonly snapshot: LatexEditorSourceSnapshot;
  observe(source: string): LatexEditorSourceSnapshot;
  edit(request: LatexVisualEditRequest, accept?: boolean): LatexVisualEditOutcome;
}
/** A real single-file patch owner for editor behavior fixtures. */
export function createLatexVisualTestOwner(
  source: string,
  rootSource?: string,
): LatexVisualTestOwner {
  let snapshot = createLatexEditorSourceSnapshot(source, rootSource);
  let observed = source;
  return {
    get snapshot() {
      return snapshot;
    },
    observe(source: string) {
      if (source !== observed && source !== snapshot.source)
        snapshot = createLatexEditorSourceSnapshot(source, snapshot.rootSource);
      observed = source;
      return snapshot;
    },
    edit(request: LatexVisualEditRequest, accept = true): LatexVisualEditOutcome {
      if (!accept || request.snapshot.id !== snapshot.id || request.edit.source !== snapshot.source)
        return { accepted: false, reason: "The native source owner changed." };
      if (request.edit.physical?.length)
        return { accepted: false, reason: "This fixture owns one native file." };
      const previous = snapshot;
      const next = applyDocumentSourcePatches(previous.source, request.edit.patches);
      const root = request.edit.root;
      if (root && root.source !== previous.rootSource)
        return { accepted: false, reason: "The native root owner changed." };
      const rootSource = root
        ? applyDocumentSourcePatches(root.source, root.patches)
        : previous.rootSource;
      snapshot = createLatexEditorSourceSnapshot(next, rootSource);
      return {
        accepted: true,
        snapshot,
        inverseEdit: {
          source: next,
          patches: invertLatexSourcePatches(previous.source, request.edit.patches),
          ...(root
            ? {
                root: {
                  source: rootSource!,
                  patches: invertLatexSourcePatches(root.source, root.patches),
                },
              }
            : {}),
        },
      };
    },
  };
}

export function useLatexVisualTestOwner(source: string) {
  const [owner] = useState(() => createLatexVisualTestOwner(source));
  owner.observe(source);
  return owner;
}

/** A Tiptap instance can exist before its view mounts, or outlive its detached view. */
export function readMountedLatexVisualTestEditor(container: HTMLElement): Editor | null {
  const element = container.querySelector<HTMLElement & { editor?: Editor }>(
    ".scient-latex-visual-document",
  );
  const editor = element?.editor;
  if (!element?.isConnected || !editor || editor.isDestroyed || !editor.isInitialized) return null;
  return editor.view.dom === element ? editor : null;
}
