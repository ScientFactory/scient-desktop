import type { ComponentProps, ComponentPropsWithoutRef } from "react";
import type { LatexFieldPiece } from "./latexFieldPieces";
import { LatexTextField } from "./LatexTextField";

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
            value={piece.text}
            // A line break is a locked piece of its own, never typed inside a field.
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
              else field.onKeyDown?.(event);
            }}
            onValueChange={(text) =>
              onPiecesChange(pieces.map((item, at) => (at === index ? { ...item, text } : item)))
            }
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
