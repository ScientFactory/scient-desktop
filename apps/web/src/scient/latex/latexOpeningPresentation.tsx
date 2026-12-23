import { useEffect, useRef, useState } from "react";
import { T } from "gt-react";
import "./latexOpeningPresentation.css";

const LATEX_DOCUMENT_PREPARATION_LABEL = "Preparing document…";

/** The reading-area message from file admission until the document is parsed. */
interface PreparationProps {
  detail?: string;
  onRetry?: (() => void) | undefined;
  onSource?: () => void;
}

export function LatexDocumentPreparation(props: PreparationProps = {}) {
  // A new stage owns a fresh visible-time budget and recovery notice.
  return <PreparationStage key={JSON.stringify([props.detail, !!props.onSource])} {...props} />;
}

function PreparationStage({ detail, onRetry, onSource }: PreparationProps) {
  const canRecover = !!onSource;
  const host = useRef<HTMLDivElement>(null);
  const [elapsed, setElapsed] = useState(0);
  // Hidden tabs cannot measure their paper. Only count visible time and
  // reset the stall clock when opening advances to a different stage.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure visible time with a timer scoped to this opening stage.
  useEffect(() => {
    if (!canRecover) return;
    let seconds = 0;
    const timer = window.setInterval(() => {
      const node = host.current;
      if (!node || node.ownerDocument.hidden || !node.clientWidth || !node.clientHeight) return;
      seconds += 1;
      if (seconds === 5 || seconds === 10) setElapsed(seconds);
      if (seconds === 10) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [canRecover]);

  return (
    <div
      className="scient-latex-document-preparation"
      ref={host}
      role="status"
      aria-live="polite"
      aria-busy={elapsed < 10}
    >
      <span data-latex-preparation-spinner="true" aria-hidden="true" />
      <div>
        <span>{elapsed >= 5 && detail ? detail : LATEX_DOCUMENT_PREPARATION_LABEL}</span>
        {elapsed >= 10 && (
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            {onRetry && (
              <button type="button" className="scient-latex-mode-button" onClick={onRetry}>
                <T>Retry Visual</T>
              </button>
            )}
            <button type="button" className="scient-latex-mode-button" onClick={onSource}>
              <T>Open Source</T>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
