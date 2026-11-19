import type { Editor } from "@tiptap/core";
import { createContext, useState, useSyncExternalStore } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { NodeSelection, type EditorState } from "@tiptap/pm/state";
import { countSelectedWords } from "../writing/caretStatus";
import { latexFontState } from "./latexFontCommands";

export const LatexInlineOwnerContext = createContext<Editor | null>(null);

// The document owns history/source; an inline field owns its local caret.
const targets = new WeakMap<Editor, Editor>();
const listeners = new WeakMap<Editor, Set<() => void>>();
export function activateLatexEditingTarget(owner: Editor, field: Editor): void {
  if (targets.get(owner) === field) return;
  targets.set(owner, field);
  listeners.get(owner)?.forEach((listener) => listener());
}
export function clearLatexEditingTarget(owner: Editor, field?: Editor): void {
  if ((!field || targets.get(owner) === field) && targets.delete(owner))
    listeners.get(owner)?.forEach((listener) => listener());
}
export function latexEditingTarget(owner: Editor): Editor {
  if (!owner.isDestroyed && document.activeElement === owner.view.dom) {
    targets.delete(owner);
    return owner;
  }
  const field = targets.get(owner);
  return field && !field.isDestroyed ? field : owner;
}

/** Menus and selection status subscribe to the same caret owner as commands. */
function useLatexEditingTarget(owner: Editor | null): Editor | null {
  const subscribe = (listener: () => void) => {
    if (!owner) return () => {};
    const subscriptions = listeners.get(owner) ?? new Set<() => void>();
    listeners.set(owner, subscriptions);
    subscriptions.add(listener);
    const focus = () => clearLatexEditingTarget(owner);
    owner.on("focus", focus);
    return () => {
      subscriptions.delete(listener);
      owner.off("focus", focus);
    };
  };
  const snapshot = () => (owner ? latexEditingTarget(owner) : null);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

interface EditingSnapshot<T> {
  editor: Editor | null;
  state: EditorState | null;
  editable: boolean | undefined;
  value: T;
}

interface EditingSnapshotStore<T> {
  readonly editor: Editor | null;
  readonly select: (editor: Editor | null) => T;
  readonly equal: (before: T, after: T) => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => EditingSnapshot<T>;
}

/** One editor's cached selected data; the store, not render, holds the last published snapshot. */
function createEditingSnapshotStore<T>(
  editor: Editor | null,
  select: (editor: Editor | null) => T,
  equal: (before: T, after: T) => boolean,
): EditingSnapshotStore<T> {
  let selected: EditingSnapshot<T> | null = null;
  let observed: EditingSnapshot<T> | null = null;
  const read = () => {
    const state = editor?.state ?? null;
    const editable = editor?.isEditable;
    if (
      !selected ||
      selected.editor !== editor ||
      selected.state !== state ||
      selected.editable !== editable
    )
      selected = { editor, state, editable, value: select(editor) };
    return selected;
  };
  const same = (before: EditingSnapshot<T>, after: EditingSnapshot<T>) =>
    before.editor === after.editor &&
    before.editable === after.editable &&
    equal(before.value, after.value);
  observed = read();
  return {
    editor,
    select,
    equal,
    subscribe: (listener) => {
      if (!editor) return () => {};
      const publish = () => {
        const next = read();
        if (observed && same(observed, next)) return;
        observed = next;
        listener();
      };
      editor.on("transaction", publish);
      editor.on("update", publish);
      return () => {
        editor.off("transaction", publish);
        editor.off("update", publish);
      };
    },
    snapshot: () => {
      const next = read();
      if (!observed || !same(observed, next)) observed = next;
      return observed;
    },
  };
}

/** Keep commands on the live editor while subscriptions publish only their selected data. */
function useLatexEditingSnapshot<T>(
  owner: Editor | null,
  select: (editor: Editor | null) => T,
  equal: (before: T, after: T) => boolean,
) {
  const editor = useLatexEditingTarget(owner);
  // Held in state so its cached snapshot outlives compiler cache eviction;
  // a new target or selection starts a new store.
  const [store, setStore] = useState(() => createEditingSnapshotStore(editor, select, equal));
  let current = store;
  if (store.editor !== editor || store.select !== select || store.equal !== equal) {
    current = createEditingSnapshotStore(editor, select, equal);
    setStore(current);
  }
  // Editability can change without replacing EditorState. Include it in the
  // stable snapshot so formatting controls still react to that transition.
  const state = useSyncExternalStore(current.subscribe, current.snapshot, current.snapshot);
  return { editor, value: state.value };
}

interface EditingPresentation {
  formattingAvailable: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  subscript: boolean;
  superscript: boolean;
  smallCaps: boolean;
  code: boolean;
  fontFamily: string | null;
  fontFamilyMixed: boolean;
  fontSize: number | null;
  fontSizeMixed: boolean;
  selectedWords: number | null;
}

function editingPresentation(editor: Editor | null, baseFontPt: 10 | 11 | 12): EditingPresentation {
  const selection = editor?.state.selection;
  const font = latexFontState(editor, baseFontPt);
  return {
    formattingAvailable: Boolean(
      editor?.isEditable &&
      selection &&
      !(selection instanceof NodeSelection) &&
      selection.$from.parent.isTextblock,
    ),
    bold: editor?.isActive("bold") ?? false,
    italic: editor?.isActive("italic") ?? false,
    underline: Boolean(editor?.isActive("underline") || editor?.isActive("latexUline")),
    strike: editor?.isActive("latexStrike") ?? false,
    subscript: editor?.isActive("latexSubscript") ?? false,
    superscript: editor?.isActive("latexSuperscript") ?? false,
    smallCaps: editor?.isActive("latexSmallCaps") ?? false,
    code: editor?.isActive("code") ?? false,
    fontFamily: font.family,
    fontFamilyMixed: font.familyMixed,
    fontSize: font.size,
    fontSizeMixed: font.sizeMixed,
    selectedWords: editor ? countSelectedWords(editor.state) : null,
  };
}

const sameEditingPresentation = (before: EditingPresentation, after: EditingPresentation) =>
  before.formattingAvailable === after.formattingAvailable &&
  before.bold === after.bold &&
  before.italic === after.italic &&
  before.underline === after.underline &&
  before.strike === after.strike &&
  before.subscript === after.subscript &&
  before.superscript === after.superscript &&
  before.smallCaps === after.smallCaps &&
  before.code === after.code &&
  before.fontFamily === after.fontFamily &&
  before.fontFamilyMixed === after.fontFamilyMixed &&
  before.fontSize === after.fontSize &&
  before.fontSizeMixed === after.fontSizeMixed &&
  before.selectedWords === after.selectedWords;

/** Typing at a collapsed caret need not render unchanged controls. Selection,
 * formatting, ownership and editability changes still publish immediately.
 */
export function useLatexEditingPresentation(owner: Editor | null, baseFontPt: 10 | 11 | 12 = 10) {
  const select = useStableCallback((target: Editor | null) =>
    editingPresentation(target, baseFontPt),
  );
  const { editor, value } = useLatexEditingSnapshot(owner, select, sameEditingPresentation);
  return { editor, ...value };
}
