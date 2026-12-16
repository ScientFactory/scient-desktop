import { textDirection } from "~/textDirection";

// Explicit line breaks can switch languages. Keep soft wraps in the same
// paragraph so an English term at the start of a Hebrew line stays in context.
export function PreviewAnnotationComment({ text }: { text: string }) {
  return text.split(/\r\n?|\n/u).map((line, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- Read-only lines can repeat and never reorder.
    <div key={index} dir={textDirection(line)}>
      {line || <br />}
    </div>
  ));
}
