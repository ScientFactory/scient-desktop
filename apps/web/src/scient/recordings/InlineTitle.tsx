import { useRef, useState } from "react";

/**
 * A page title edited where it is: it reads as the heading and becomes a field on focus. An empty
 * value shows the placeholder, which is the name the page uses until one is given.
 */
export function InlineTitle({
  value,
  placeholder,
  label,
  disabled = false,
  onCommit,
}: {
  value: string;
  placeholder?: string;
  label: string;
  disabled?: boolean;
  onCommit: (title: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const canceled = useRef(false);
  return (
    <input
      aria-label={label}
      disabled={disabled}
      maxLength={200}
      dir="auto"
      value={draft ?? value}
      placeholder={placeholder}
      className="-ms-1.5 w-full min-w-0 truncate rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-base font-medium outline-none placeholder:text-foreground enabled:hover:border-border focus-visible:border-ring disabled:opacity-100"
      onChange={(event) => setDraft(event.currentTarget.value)}
      onFocus={() => {
        canceled.current = false;
      }}
      onBlur={() => {
        const next = draft?.trim();
        setDraft(undefined);
        if (!canceled.current && next !== undefined && next !== value) onCommit(next);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          canceled.current = true;
          event.currentTarget.blur();
        }
      }}
    />
  );
}
