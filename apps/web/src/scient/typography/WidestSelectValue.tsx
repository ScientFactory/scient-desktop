// SCIENT-OWNED: a select value as wide as the longest of its options, so the list fits its text
// in any font, size and language, and keeps its width when the value changes.
import { SelectValue } from "../../components/ui/select";

export function WidestSelectValue({
  value,
  options,
}: {
  readonly value: string;
  readonly options: readonly string[];
}) {
  return (
    <SelectValue>
      {/* Every option shares one grid cell, so the cell takes the widest one; the others are
          hidden from sight and from assistive technology but keep their room. */}
      <span className="inline-grid">
        {options.map((option) => (
          <span
            key={option}
            className={
              option === value ? "col-start-1 row-start-1" : "invisible col-start-1 row-start-1"
            }
          >
            {option}
          </span>
        ))}
      </span>
    </SelectValue>
  );
}
