import { useState, type ComponentProps, type ComponentPropsWithoutRef } from "react";
import type { LatexFieldPiece } from "./latexFieldPieces";
import { LatexTextField } from "./LatexTextField";

// Two texts a field can show for the same run: they differ only in how many spaces stand.
const spacing = (text: string) => text.replace(/\s+/gu, " ").trim();

type Props = Omit<ComponentPropsWithoutRef<"textarea">, "value" | "onChange"> & {
  pieces: readonly LatexFieldPiece[];
  draftKey?: string | undefined;
  onPiecesChange: (pieces: LatexFieldPiece[]) => void;
  onRemoveEmpty?: ComponentProps<typeof LatexTextField>["onRemoveEmpty"] | undefined;
};

/**
 * A declared field as its pieces: each run of text is a field of its own, and the commands and
 * marks between them are shown as written, never edited.
 */
export function LatexFieldPiecesView({
  pieces,
  draftKey,
  disabled,
  hidden,
  onPiecesChange,
  onRemoveEmpty,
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
  return (
    <span {...data} hidden={hidden} className="scient-latex-field-pieces">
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
            // A line break is a locked piece of its own, never typed inside a field.
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
              else field.onKeyDown?.(event);
            }}
            onValueChange={(text, _fieldId, kept) => {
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
