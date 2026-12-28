/* oxlint-disable t3code/no-untranslated-copy -- Development-only English scenario. Its sample requests, controls and local phrase matcher share one vocabulary. */
import { CheckIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";

interface Option {
  id: string;
  label: string;
  hint?: string;
}

// Keep the current value visible while the alternatives take up space below it.
export function ChoiceRow({
  title,
  value,
  description,
  selected,
  options,
  other,
  onChoose,
}: {
  title: string;
  value: string;
  description?: string | undefined;
  selected?: string | undefined;
  options: readonly Option[];
  other?: readonly Option[];
  onChoose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  const option = ({ id: key, label, hint }: Option) => (
    <Button
      key={key}
      variant="ghost"
      size="row"
      onClick={() => {
        close();
        onChoose(key);
      }}
    >
      <span className="min-w-0 flex-1 text-start wrap-anywhere">
        {label}
        {hint && <span className="ms-2 font-normal text-muted-foreground">{hint}</span>}
      </span>
      {key === selected && (
        <>
          <CheckIcon />
          <span className="sr-only">Current</span>
        </>
      )}
    </Button>
  );
  const action = selected === undefined || selected === "" ? "Choose" : "Change";
  return (
    <SettingsRow
      compactControl
      title={title}
      description={<span className="wrap-anywhere">{value}</span>}
      status={description}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          close();
        }
      }}
      control={
        <Button
          ref={trigger}
          size="compact"
          variant="outline"
          aria-label={open ? "Close " + title + " choices" : action + " " + title}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          {open ? "Close" : action}
        </Button>
      }
    >
      {open && (
        <div id={id} role="group" aria-label={title + " choices"} className="mt-3 border-t py-2">
          {options.map(option)}
          {other?.length ? (
            <>
              <p className="px-2 pt-3 pb-1 text-xs text-muted-foreground">
                Other saved details · This form only
              </p>
              {other.map(option)}
            </>
          ) : null}
        </div>
      )}
    </SettingsRow>
  );
}
