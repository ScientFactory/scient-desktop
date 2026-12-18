import { CheckIcon, CopyIcon, XIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { Button } from "../../components/ui/button";
import { VoiceInputPill } from "../../components/chat/VoiceInputPill";
import type { ScientCopy, VoiceInputSession } from "../../speech/voiceInputSession";

const COPIED_SHOWN_MS = 2_500;

/**
 * A Retry whose draft could not take its text put it on the clipboard. "Copied" shows briefly; a
 * copy the clipboard refused keeps the text here, behind a Copy button, until it is copied or
 * dismissed. Each Retry has its own pill.
 */
export function CopiedTranscriptPill({
  session,
  copy,
}: {
  readonly session: VoiceInputSession;
  readonly copy: ScientCopy;
}) {
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a copied transcript's note leaves on its own
  useEffect(() => {
    if (!copy.copied) return;
    const timer = window.setTimeout(() => session.dismissCopiedTranscript(copy), COPIED_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [copy, session]);
  return (
    <VoiceInputPill>
      <Button
        type="button"
        size="icon-sm-pill"
        variant="ghost"
        aria-label={gt`Dismiss`}
        onClick={() => session.dismissCopiedTranscript(copy)}
        className="shrink-0"
      >
        <XIcon />
      </Button>
      {copy.copied ? (
        <span role="status" className="flex items-center gap-1 pe-3 text-sm">
          <CheckIcon aria-hidden className="size-4" />
          {gt`Copied`}
        </span>
      ) : (
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onClick={() => session.copyTranscriptAgain(copy)}
          className="shrink-0"
        >
          <CopyIcon aria-hidden />
          {gt`Copy`}
        </Button>
      )}
    </VoiceInputPill>
  );
}
