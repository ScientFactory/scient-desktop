import { useId, useState } from "react";
import { LatexTextField, replaceLatexFieldDraft } from "./LatexTextField";
import { T, useGT } from "gt-react";

/**
 * Reference keys stay visible; the field gains a border only while editing.
 * Invalid input remains a field draft; it is never silently reset on blur.
 */
export function LatexReferenceLabelControl({
  onEdit,
  ...props
}: {
  label: string;
  value: string;
  disabled?: boolean;
  allowEmpty?: boolean;
  draftKey?: string | undefined;
  commitOn?: "idle" | "blur";
  isAvailable?: (value: string) => boolean;
  onCommit: (value: string, fieldId?: string) => void;
  onEdit?: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const messageId = useId();
  const [message, setMessage] = useState<string | null>(null);
  const validate = (value: string) =>
    !((props.allowEmpty && value === "") || /^[^{}\\%\s#$&~^]+$/u.test(value))
      ? gt`Use a label without spaces or LaTeX special characters.`
      : !(props.isAvailable?.(value) ?? true)
        ? gt`This label is already used. Choose another label.`
        : null;
  return (
    <div
      className="scient-latex-reference-label-control"
      data-dock-command-scope="latex"
      data-keybinding-capture=""
      onFocus={onEdit}
    >
      <label htmlFor={id}>
        <T context="reference label field">Label</T>
      </label>
      <div className="scient-latex-reference-label-field">
        <LatexTextField
          id={id}
          aria-label={props.label}
          aria-describedby={message ? messageId : undefined}
          aria-invalid={message !== null}
          rows={1}
          wrap="off"
          placeholder={gt`Add label`}
          spellCheck={false}
          disabled={props.disabled}
          value={props.value}
          draftKey={props.draftKey}
          commitOn={props.commitOn ?? "idle"}
          onInput={(event) => setMessage(validate(event.currentTarget.value))}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            replaceLatexFieldDraft(event.currentTarget, props.value);
            setMessage(null);
            event.currentTarget.blur();
          }}
          onValueChange={(value, fieldId) => {
            const error = validate(value);
            setMessage(error);
            if (!error) props.onCommit(value, fieldId);
          }}
        />
        {message && (
          <p id={messageId} role="status">
            {message}
          </p>
        )}
      </div>
    </div>
  );
}
