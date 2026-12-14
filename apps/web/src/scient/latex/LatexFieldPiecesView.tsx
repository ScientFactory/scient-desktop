import { useLayoutEffect, useRef, type ComponentProps, type ComponentPropsWithoutRef } from "react";
import type { LatexFieldPiece } from "./latexFieldPieces";
import { LatexTextField, replaceLatexFieldDraft } from "./LatexTextField";

// Chromium's insertText emits input without beforeinput. Give the field's input history
// the selection before the replacement, including any earlier unpublished typing.
function insertText(field: HTMLTextAreaElement, text: string) {
  field.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: text }));
  document.execCommand("insertText", false, text);
}

type Props = Omit<ComponentPropsWithoutRef<"textarea">, "value" | "onChange"> & {
  pieces: readonly LatexFieldPiece[];
  draftKey?: string | undefined;
  onPiecesChange: (pieces: LatexFieldPiece[]) => void;
  onRemoveEmpty?: ComponentProps<typeof LatexTextField>["onRemoveEmpty"] | undefined;
  /** Shift+Enter types a line break, which the declaration writes as `\\`. */
  breaks?: boolean | undefined;
  /** Prose, where a typed `'` is the apostrophe TeX prints for it. */
  prose?: boolean;
};

/**
 * A declared field as its pieces: each run of text is a field of its own, and the commands and
 * marks between them are shown as written, never edited. Enter leaves a field; Shift+Enter in a
 * title or byline types a line break, and a pasted line end is a space.
 */
export function LatexFieldPiecesView({
  pieces,
  draftKey,
  disabled,
  hidden,
  onPiecesChange,
  onRemoveEmpty,
  breaks,
  ...field
}: Props) {
  // The declaration's data attributes also mark the whole line, which carries its type size.
  const data = Object.fromEntries(Object.entries(field).filter(([key]) => key.startsWith("data-")));
  // A typed line break, once written, splits its field: the text after it is the field after
  // the break's own piece, and the caret moves there.
  const line = useRef<HTMLSpanElement>(null);
  const split = useRef<{ index: number; count: number; tail: number } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the caret into the field a written line break made, once its pieces are drawn
  useLayoutEffect(() => {
    const broken = split.current;
    split.current = null;
    if (!broken || broken.count >= pieces.length || pieces[broken.index + 1]?.text !== "\n") return;
    const fields = line.current?.querySelectorAll<HTMLTextAreaElement>("textarea");
    const at = (index: number) =>
      [...(fields ?? [])].find((item) => item.dataset.frontMatterPiece === String(index));
    const before = at(broken.index);
    if (before) replaceLatexFieldDraft(before, pieces[broken.index]?.text ?? "");
    const target = at(broken.index + pieces.length - broken.count);
    if (!target) return;
    const caret = Math.max(0, target.value.length - broken.tail);
    target.focus({ preventScroll: true });
    target.setSelectionRange(caret, caret);
  }, [pieces]);
  return (
    <span {...data} ref={line} hidden={hidden} className="scient-latex-field-pieces">
      {pieces.map((piece, index) =>
        piece.editable ? (
          <LatexTextField
            {...field}
            // oxlint-disable-next-line react/no-array-index-key -- the pieces are the argument's, in order; an edit never adds or removes one
            key={index}
            data-front-matter-piece={index}
            {...(onRemoveEmpty ? { onRemoveEmpty } : {})}
            rows={1}
            disabled={disabled}
            draftKey={draftKey ? `${draftKey}:${index}` : undefined}
            value={piece.text}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) field.onKeyDown?.(event);
              else {
                event.preventDefault();
                if (breaks && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey)
                  insertText(event.currentTarget, "\n");
              }
            }}
            // Pasted lines are one line: each line end is a space.
            onPaste={(event) => {
              const text = event.clipboardData.getData("text/plain");
              if (!/[\r\n]/u.test(text)) return field.onPaste?.(event);
              event.preventDefault();
              insertText(event.currentTarget, text.replace(/[\t ]*(?:\r\n?|\n)[\t ]*/gu, " "));
            }}
            onValueChange={(text, _fieldId, kept) => {
              if (text.includes("\n")) {
                const element = line.current?.querySelector<HTMLTextAreaElement>(
                  `textarea[data-front-matter-piece="${index}"]`,
                );
                split.current = {
                  index,
                  count: pieces.length,
                  tail: text.length - (element?.selectionEnd ?? text.length),
                };
              }
              // The text the field showed, and what this input kept of it; without the runs,
              // the field is written whole.
              const edit = { base: piece.text, same: kept ?? [] };
              onPiecesChange(
                pieces.map((item, at) => (at === index ? { ...item, text, edit } : item)),
              );
            }}
          />
        ) : (
          // oxlint-disable-next-line react/no-array-index-key -- as above
          <span key={index} className="scient-latex-field-source">
            {piece.text}
          </span>
        ),
      )}
    </span>
  );
}
