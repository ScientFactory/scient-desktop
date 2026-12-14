import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentPropsWithoutRef,
} from "react";
import type { LatexFieldPiece } from "./latexFieldPieces";
import { LatexTextField, replaceLatexFieldDraft } from "./LatexTextField";

// Two texts a field can show for the same run: they differ only in how many spaces stand.
const spacing = (text: string) => text.replace(/\s+/gu, " ").trim();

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
  // What each field last published, kept on screen while the source still reads as it: the
  // next input is placed against the text the field showed, not against TeX's spacing of it.
  const [published, setPublished] = useState<{
    count: number;
    texts: ReadonlyMap<number, string>;
  }>({ count: pieces.length, texts: new Map() });
  const shown = (index: number) => {
    const text = published.count === pieces.length ? published.texts.get(index) : undefined;
    const piece = pieces[index]!;
    return text !== undefined && spacing(text) === spacing(piece.text) ? text : piece.text;
  };
  // A typed line break, once written, splits its field: the text after it is the field after
  // the break's own piece, and the caret moves there.
  const line = useRef<HTMLSpanElement>(null);
  const split = useRef<{ index: number; count: number; tail: number } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the caret into the field a written line break made, once its pieces are drawn
  useLayoutEffect(() => {
    const broken = split.current;
    if (!broken || broken.count === pieces.length) return;
    split.current = null;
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
            value={shown(index)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) field.onKeyDown?.(event);
              else {
                event.preventDefault();
                if (breaks && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey)
                  document.execCommand("insertText", false, "\n");
              }
            }}
            // Pasted lines are one line: each line end is a space.
            onPaste={(event) => {
              const text = event.clipboardData.getData("text/plain");
              if (!/[\r\n]/u.test(text)) return field.onPaste?.(event);
              event.preventDefault();
              document.execCommand("insertText", false, text.replace(/[\t ]*\r?\n[\t ]*/gu, " "));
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
              const edit = { base: shown(index), same: kept ?? [] };
              setPublished((previous) => ({
                count: pieces.length,
                texts: new Map(previous.count === pieces.length ? previous.texts : []).set(
                  index,
                  text,
                ),
              }));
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
