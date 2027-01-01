import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const format = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("builtin"), id: Schema.Int }),
  Schema.Struct({ kind: Schema.Literal("custom"), pattern: Schema.String }),
]);
/** What a cell can have come to. A formula is not among it. */
const value = Schema.Union([
  Schema.Null,
  Schema.Struct({ text: Schema.String }),
  Schema.Struct({ number: Schema.Finite, format: Schema.optionalKey(format) }),
  Schema.Struct({ logical: Schema.Boolean }),
  Schema.Struct({ error: Schema.String }),
]);
/** Whether rows or columns selected to the end of the sheet were cut to what is in use. */
const Cut = Schema.Struct({ rows: Schema.Boolean, columns: Schema.Boolean });
export type Cut = typeof Cut.Type;
const SheetMark = Schema.Union([
  Schema.Struct({
    mark: Schema.String,
    cut: Cut,
    rows: Schema.NonEmptyArray(Schema.NonEmptyArray(value)),
  }),
  Schema.Struct({
    mark: Schema.String,
    cut: Cut,
    refused: Schema.optionalKey(Schema.Struct({ cell: Schema.String, reason: Schema.String })),
  }),
]);
/** The mark that goes on the clipboard with cells: which copy it was, and what the cells came to. */
type SheetMark = typeof SheetMark.Type;
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SheetMark), {
  // A cell that is said to be two things is damaged.
  onExcessProperty: "error",
});

/** Undefined when it is damaged, or its rows do not make a block. */
export function readMark(text: string): SheetMark | undefined {
  const mark = Option.getOrUndefined(decode(text));
  if (!mark || !("rows" in mark)) return mark;
  const width = mark.rows[0].length;
  return mark.rows.some((row) => row.length !== width) ? undefined : mark;
}
