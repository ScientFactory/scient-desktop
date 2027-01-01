import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils.ts";
import { formatVoiceTimer } from "./useScientVoiceController.ts";

/** How long the recording has run, from `performance.now()` when the microphone opened. */
export function VoiceElapsed({
  startedAt,
  className,
}: {
  readonly startedAt: number;
  readonly className?: string;
}) {
  const gt = useGT();
  const [now, setNow] = useState(() => performance.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances the elapsed-time display on an interval while recording
  useEffect(() => {
    const interval = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(interval);
  }, []);
  return (
    <span
      dir="ltr"
      aria-label={gt`Time recorded`}
      className={cn("shrink-0 text-muted-foreground text-xs tabular-nums", className)}
    >
      {formatVoiceTimer(now - startedAt)}
    </span>
  );
}
