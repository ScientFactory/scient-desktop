import { Input } from "~/components/ui/input";
import { T, useGT, Var } from "gt-react";

type Entry = { raw: string; body: string; label: string; sourceMode: boolean };
export function ReferenceEditor({
  draft,
  disabled,
  change,
}: {
  draft: Entry;
  disabled: boolean;
  change: (patch: Partial<Entry>) => void;
}) {
  const gt = useGT();
  return draft.sourceMode ? (
    <label>
      <T>Entry source</T>
      <textarea
        aria-label={gt`Bibliography entry source`}
        value={draft.raw}
        disabled={disabled}
        rows={10}
        onChange={(event) => change({ raw: event.target.value })}
      />
    </label>
  ) : (
    <>
      <label>
        <T>Custom label (optional)</T>
        <Input
          value={draft.label}
          disabled={disabled}
          onChange={(event) => change({ label: event.target.value })}
        />
      </label>
      <label>
        <T>Entry text (LaTeX)</T>
        <textarea
          aria-label={gt`Reference entry text`}
          value={draft.body}
          rows={6}
          disabled={disabled}
          onChange={(event) => change({ body: event.target.value })}
        />
      </label>
      <p className="scient-latex-references-help">
        <T>
          Formatting such as <Var>{"\\emph{title}"}</Var> is preserved.
        </T>
      </p>
    </>
  );
}
