import { T, useGT } from "gt-react";
import { LatexDocumentPreparation } from "./latexOpeningPresentation";

export function ProjectOpening(props: {
  error: string | null | undefined;
  canRetry: boolean;
  onRetryRootResolution: (() => void) | undefined;
  rootResolutionPending: boolean | undefined;
  onOpenSource: () => void;
}) {
  const gt = useGT();
  return props.error ? (
    <div className="scient-latex-placeholder" role="status">
      <span>{props.error}</span>
      {props.canRetry && props.onRetryRootResolution ? (
        <button
          type="button"
          className="scient-latex-mode-button"
          onClick={props.onRetryRootResolution}
          disabled={props.rootResolutionPending}
        >
          <T>Retry opening document</T>
        </button>
      ) : null}
    </div>
  ) : (
    <LatexDocumentPreparation
      detail={gt`Reading project files…`}
      onRetry={props.onRetryRootResolution}
      onSource={props.onOpenSource}
    />
  );
}
