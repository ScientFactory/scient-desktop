import { shortcutLetter } from "../keyboard/keys";
import { fieldNavigation } from "./latexFieldNavigation";
import {
  activateLatexContext,
  isLatexEditingMenuEvent,
  latexContextRoot,
} from "./latexContextEvents";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { moveFocus, openFieldNow } from "../writing/menuCommand";
import { preserveLatexCaret } from "./latexObjectCaret";
import { LatexTextField } from "./LatexTextField";
import { isLatexMaketitle } from "./latexDocumentStructure";
import type { LatexFrontMatterEntry } from "./latexVisualDocument";
import { latexFieldTakesBreaks, type LatexFieldPiece } from "./latexFieldPieces";
import { LatexFieldPiecesView } from "./LatexFieldPiecesView";
import { LatexLanguageContext } from "./LatexLanguageContext";
import { latexLanguageLabels } from "./latexLanguage";
import { useGT } from "gt-react";

const entries = (attrs: Record<string, unknown>) =>
  (Array.isArray(attrs.frontMatter) ? attrs.frontMatter : []) as readonly LatexFrontMatterEntry[];

/** Every title the block shows is one empty text field. */
const emptyTitle = (attrs: Record<string, unknown>) =>
  !attrs.title &&
  entries(attrs).every(
    (entry) =>
      entry.name !== "title" ||
      (entry.pieces.length === 1 && entry.pieces[0]!.editable && !entry.pieces[0]!.text),
  );

type Props = Pick<NodeViewProps, "node" | "editor" | "updateAttributes" | "selected" | "getPos"> & {
  editable: boolean;
  draftKey: string | null;
};

export function LatexTitleView({
  node,
  editor,
  updateAttributes,
  selected,
  editable,
  getPos,
  draftKey,
}: Props) {
  const gt = useGT();
  const placeholder = gt({ context: "document title placeholder" })`Title`;
  const labels = latexLanguageLabels(useContext(LatexLanguageContext));
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const [active, setActive] = useState(false);
  const [addingAuthor, setAddingAuthor] = useState(false);
  const [addingDate, setAddingDate] = useState(false);
  const frontMatter = entries(node.attrs);
  // A title, author or date the document does not declare: the field that adds it.
  const add = (name: "title" | "author" | "date") =>
    typeof node.attrs[name] === "string" ? (node.attrs[name] as string) : null;
  // Use the same keyed field before and after the first author declaration
  // reaches the source, even if the declaration is inserted ahead of a date.
  const pendingAuthor: LatexFrontMatterEntry | null =
    addingAuthor && add("author") !== null
      ? { name: "author", index: -1, pieces: [{ text: add("author")!, editable: true }] }
      : null;
  const displayed = pendingAuthor ? [...frontMatter, pendingAuthor] : frontMatter;
  const firstAuthor = displayed.find((entry) => entry.name === "author");
  const exit = (direction: -1 | 1) => {
    const position = getPos();
    if (typeof position !== "number") return;
    const boundary = direction < 0 ? position : position + node.nodeSize;
    editor.view.dispatch(
      editor.state.tr.setSelection(
        Selection.findFrom(editor.state.doc.resolve(boundary), direction, true) ??
          Selection.findFrom(editor.state.doc.resolve(boundary), -direction, true) ??
          Selection.near(editor.state.doc.resolve(boundary), direction),
      ),
    );
    editor.commands.focus(undefined, { scrollIntoView: false });
    setActive(false);
  };
  // `settle` is the cleared field's attributes.
  const removeEmptyTitle = (settle: Record<string, unknown>) => {
    if (!editable || !editor.isEditable || editor.isDestroyed) return;
    const position = getPos();
    if (typeof position !== "number") return;
    const current = editor.state.doc.nodeAt(position);
    if (
      !current ||
      current.type !== node.type ||
      current.attrs.kind !== "title" ||
      // A title block drawn at its declarations keeps them; `\maketitle` would need them.
      !isLatexMaketitle(String(current.attrs.raw ?? "")) ||
      !emptyTitle({ ...current.attrs, ...settle })
    )
      return;
    // Settle a just-cleared field before removing its block, so Undo restores
    // the empty title even when the typing publication has not run yet.
    if (Object.entries(settle).some(([key, value]) => current.attrs[key] !== value))
      updateAttributes(settle);
    const cleared = editor.state.doc.nodeAt(position);
    if (!cleared || !emptyTitle(cleared.attrs)) return;
    const transaction = closeHistory(editor.state.tr).delete(position, position + cleared.nodeSize);
    const boundary = Math.min(position, transaction.doc.content.size);
    const caret =
      Selection.findFrom(transaction.doc.resolve(boundary), 1, true) ??
      Selection.findFrom(transaction.doc.resolve(boundary), -1, true);
    if (caret) transaction.setSelection(caret);
    else {
      transaction.insert(boundary, editor.schema.nodes.paragraph!.create());
      transaction.setSelection(TextSelection.create(transaction.doc, boundary + 1));
    }
    editor.view.dispatch(transaction.scrollIntoView());
    if (!editor.state.doc.eq(transaction.doc)) return;
    editor.view.dispatch(closeHistory(editor.state.tr));
    editor.view.focus();
    setActive(false);
  };
  const activate = () => {
    if (!editable) return;
    activateLatexContext(editor.view.dom, id);
    setActive(true);
  };
  const activateLatest = useEffectEvent((field: "title" | "author" | "date") => {
    if (field === "author" && add("author") !== null) setAddingAuthor(true);
    if (field === "date") setAddingDate(true);
    activate();
  });
  // Selecting the block activates it: the state now, the context announcement after commit.
  const [activatedSelection, setActivatedSelection] = useState(false);
  if (activatedSelection !== selected) {
    setActivatedSelection(selected);
    if (selected && editable) setActive(true);
  }
  const announceSelectedContext = useEffectEvent(() => {
    if (editable) activateLatexContext(editor.view.dom, id);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- announces the selected context to the editor when selection changes
  useEffect(() => {
    if (selected) announceSelectedContext();
  }, [selected]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for context-activate events on the latex context root DOM scope until unmount
  useEffect(() => {
    const deactivate = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) setActive(false);
    };
    const scope = latexContextRoot(editor.view.dom);
    scope.addEventListener("scient-latex-context-activate", deactivate);
    return () => scope.removeEventListener("scient-latex-context-activate", deactivate);
  }, [editor, id]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for outside pointer and focus events on the document while the title is active
  useEffect(() => {
    if (!active) return;
    const outside = (event: PointerEvent) => {
      if (isLatexEditingMenuEvent(event, editor.view.dom)) return;
      const path = event.composedPath();
      if (!path.includes(root.current!)) setActive(false);
    };
    const focusOutside = (event: globalThis.FocusEvent) => {
      if (isLatexEditingMenuEvent(event, editor.view.dom)) return;
      const path = event.composedPath();
      if (!path.includes(root.current!)) setActive(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", focusOutside);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", focusOutside);
    };
  }, [active, editor]);
  // Listening from layout, the view hears the command in the task that mounted it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for edit-title events on the root DOM node until unmount
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    // The field opens and takes focus in the command's task, so the next keys reach it.
    const edit = (event: Event) => {
      const field = (event as CustomEvent<"title" | "author" | "date">).detail;
      openFieldNow(
        () => activateLatest(field),
        () => root.current?.querySelector<HTMLTextAreaElement>(`[aria-label="Document ${field}"]`),
        { preventScroll: true },
      );
    };
    element.addEventListener("scient-latex-edit-title", edit);
    return () => element.removeEventListener("scient-latex-edit-title", edit);
  }, []);
  return (
    <NodeViewWrapper
      ref={root}
      data-latex-context-root={id}
      className="scient-latex-title-preview"
      contentEditable={false}
      data-active={active || undefined}
      onFocusCapture={(event: FocusEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.target)) return;
        activate();
        if (event.target instanceof HTMLTextAreaElement) {
          preserveLatexCaret(editor.view);
        }
      }}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (!(event.target instanceof HTMLTextAreaElement) || event.nativeEvent.isComposing) return;
        const navigation = fieldNavigation("title", event);
        if ((event.ctrlKey || event.metaKey) && shortcutLetter(event) === "z") {
          event.preventDefault();
          event.stopPropagation();
          if (event.shiftKey) editor.commands.redo();
          else editor.commands.undo();
        } else if (event.key === "Escape" || (navigation === "exit" && !event.shiftKey)) {
          event.preventDefault();
          event.stopPropagation();
          event.target.blur();
          exit(1);
        } else if (navigation === "previous" || navigation === "next") {
          const fields = [
            ...(root.current?.querySelectorAll<HTMLTextAreaElement>("textarea:not(:disabled)") ??
              []),
          ];
          const direction = navigation === "previous" ? -1 : 1;
          const index = fields.indexOf(event.target) + direction;
          event.preventDefault();
          if (fields[index]) moveFocus(() => fields[index], { preventScroll: true });
          else exit(direction);
        }
      }}
      onPointerDown={activate}
    >
      {add("title") === null ? null : (
        <LatexTextField
          // oxlint-disable-next-line t3code/no-untranslated-copy -- identifies the field: latexVisualObjectSourceRange.ts and documents/focusNewDocument.ts match this English label
          aria-label="Document title"
          prose
          placeholder={placeholder}
          rows={1}
          disabled={!editable}
          // An added declaration is written once, when the field is left; it then is an entry.
          commitOn="blur"
          value={add("title")!}
          onValueChange={(title) => updateAttributes({ title })}
          onRemoveEmpty={() => removeEmptyTitle({ title: "" })}
        />
      )}
      {displayed.map((entry, index) => {
        const lone = entry.pieces.length === 1 && entry.pieces[0]!.editable;
        const settle = (pieces: LatexFieldPiece[]) =>
          entry === pendingAuthor
            ? { author: pieces[0]!.text }
            : {
                frontMatter: frontMatter.map((item, at) =>
                  at === index ? { ...item, pieces } : item,
                ),
              };
        const field = (
          <LatexFieldPiecesView
            key={entry === firstAuthor ? "first-author" : index}
            // oxlint-disable-next-line t3code/no-untranslated-copy -- identifies the field like "Document author"; latexVisualObjectSourceRange.ts reads its index
            aria-label={`Document ${entry.name}`}
            prose
            data-front-matter={entry === pendingAuthor ? undefined : entry.name}
            data-front-matter-index={entry === pendingAuthor ? undefined : entry.index}
            placeholder={entry.name === "title" ? placeholder : undefined}
            // An empty date prints nothing and is shown only while it is written.
            hidden={entry.name === "date" && lone && !entry.pieces[0]!.text && !addingDate}
            onFocus={entry.name === "date" ? () => setAddingDate(true) : undefined}
            onBlur={
              entry === firstAuthor
                ? () => setAddingAuthor(false)
                : entry.name === "date"
                  ? () => setAddingDate(false)
                  : undefined
            }
            disabled={!editable}
            draftKey={
              draftKey && !(addingAuthor && entry === firstAuthor)
                ? `${draftKey}:front-matter:${entry.index}`
                : undefined
            }
            pieces={entry.pieces}
            breaks={entry !== pendingAuthor && latexFieldTakesBreaks(entry.name)}
            onPiecesChange={(pieces) => updateAttributes(settle(pieces))}
            onRemoveEmpty={
              entry.name === "title" && lone
                ? () => removeEmptyTitle(settle([{ ...entry.pieces[0]!, text: "" }]))
                : undefined
            }
          />
        );
        // Keywords and CCS concepts declared in the preamble are named, like their own lines.
        const label =
          entry.name === "keywords"
            ? labels.keywords
            : entry.name === "ccsdesc"
              ? labels.concepts
              : null;
        if (label)
          return (
            // oxlint-disable-next-line react/no-array-index-key -- as above
            <div key={index} className="scient-latex-keywords">
              <strong>{label}</strong>
              {field}
            </div>
          );
        if (!entry.mark) return field;
        // authblk's label prints beside the line's text and is never part of the field.
        const mark = <sup className="scient-latex-front-matter-mark">{entry.mark}</sup>;
        return (
          // oxlint-disable-next-line react/no-array-index-key -- as above
          <span key={index} className="scient-latex-front-matter-line">
            {entry.markAfter ? null : mark}
            {field}
            {entry.markAfter ? mark : null}
          </span>
        );
      })}
      {add("date") !== null && addingDate ? (
        <LatexTextField
          // oxlint-disable-next-line t3code/no-untranslated-copy -- identifies the field: latexVisualObjectSourceRange.ts and documents/focusNewDocument.ts match this English label
          aria-label="Document date"
          prose
          rows={1}
          disabled={!editable}
          commitOn="blur"
          value={add("date")!}
          onValueChange={(date) => updateAttributes({ date })}
          onBlur={() => setAddingDate(false)}
        />
      ) : null}
    </NodeViewWrapper>
  );
}
