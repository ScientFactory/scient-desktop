import { useGT } from "gt-react";
import { InfoIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

export function MoreSpeechModels({
  label,
  renderModels,
}: {
  label: string;
  renderModels: () => ReactNode;
}) {
  const gt = useGT();
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2">
      <Button
        type="button"
        size="sm"
        variant="ghost-muted"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((previous) => !previous)}
      >
        {open ? gt`Show fewer models` : label}
      </Button>
      <div id={id} hidden={!open}>
        {open && <div className="mt-2 grid gap-3 md:grid-cols-2">{renderModels()}</div>}
      </div>
    </div>
  );
}

export function SpeechModelSummary({ children }: { children: ReactNode }) {
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 *:min-h-min *:max-w-full *:whitespace-normal *:data-[slot=badge]:leading-3.5 sm:*:data-[slot=badge]:leading-3">
      {children}
    </span>
  );
}

export function CompactSpeechModelCard({
  name,
  summary,
  action,
  progress,
  children,
}: {
  name: string;
  summary: ReactNode;
  action?: ReactNode;
  progress?: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const infoButton = useRef<HTMLButtonElement>(null);
  return (
    <Popover>
      <div className="relative min-w-0 rounded-xl border border-border/70 bg-card/50 px-3 py-2.5 transition-colors has-[[data-speech-model-body]:hover]:bg-muted/50 has-[[data-speech-model-body]:focus-visible]:outline has-[[data-speech-model-body]:focus-visible]:outline-ring">
        <div className="flex items-center gap-2">
          <PopoverTrigger
            data-speech-model-body
            aria-label={gt`Open details for ${{ model: name }}`}
            render={
              <button
                type="button"
                className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-start wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-xl"
              />
            }
          >
            <span className="text-sm font-medium leading-5">{name}</span>
            <SpeechModelSummary>{summary}</SpeechModelSummary>
          </PopoverTrigger>
          <div className="pointer-events-none relative z-10 flex shrink-0 items-center gap-1.5 [&>button]:pointer-events-auto">
            <PopoverTrigger
              openOnHover
              delay={150}
              closeDelay={100}
              render={
                <Button
                  ref={infoButton}
                  tabIndex={-1}
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Details for ${{ model: name }}`}
                />
              }
            >
              <InfoIcon />
            </PopoverTrigger>
            <div className="grid min-w-10 place-items-center [&>button]:pointer-events-auto">
              {action}
            </div>
          </div>
        </div>
        {progress}
      </div>
      <PopoverPopup anchor={infoButton} width="sm" padding="comfortable" align="end">
        <div className="space-y-2">
          <PopoverTitle>{name}</PopoverTitle>
          {children}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
