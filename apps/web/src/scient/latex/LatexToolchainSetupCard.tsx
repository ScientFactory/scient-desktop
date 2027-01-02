/**
 * The card a document shows instead of a PDF when this computer has no LaTeX
 * engine: an offer to install the one Scient pins, the progress of that
 * install, or — where Scient has nothing to offer — what to install by hand.
 */
import type {
  ScientLatexManagedInstallState,
  ScientLatexUnusableToolchain,
} from "@t3tools/contracts/scientLatex";
import { Download, RotateCw, TriangleAlert } from "lucide-react";
import { Spinner } from "~/components/ui/spinner";
import { useGT, useMessages } from "gt-react";

import { latexSetupCardModel } from "./latexToolchainSetupModel";
import type { LatexDocumentCompiler } from "./compilerChoices";

export function LatexToolchainSetupCard(props: {
  readonly canInstallManaged: boolean;
  readonly managedInstall: ScientLatexManagedInstallState | null;
  readonly installRequesting: boolean;
  /** The probe still finds no engine, which is why this card is on screen. */
  readonly toolchainMissing: boolean;
  readonly requiredCompiler?: LatexDocumentCompiler | null;
  readonly downloadBytes?: number | null;
  /** A driver that exists but did not run, named so the card can say why. */
  readonly unusableToolchain?: ScientLatexUnusableToolchain | null;
  readonly disabled?: boolean;
  readonly onInstall: () => void;
}) {
  const { canInstallManaged, managedInstall, installRequesting, toolchainMissing } = props;
  const gt = useGT();
  const messages = useMessages();
  const model = latexSetupCardModel(
    {
      canInstallManaged,
      install: managedInstall,
      requesting: installRequesting,
      toolchainMissing,
      requiredCompiler: props.requiredCompiler ?? null,
      downloadBytes: props.downloadBytes ?? null,
      unusableToolchain: props.unusableToolchain ?? null,
    },
    messages,
  );

  return (
    <div className="scient-latex-placeholder scient-latex-tools-notice" aria-live="polite">
      {model.busy ? (
        <Spinner
          size="lg"
          tone="muted"
          role={undefined}
          aria-label={undefined}
          aria-hidden="true"
        />
      ) : model.kind === "failed" ? (
        <TriangleAlert className="size-5 text-destructive" aria-hidden="true" />
      ) : model.kind === "offer" ? (
        <Download className="size-5 text-muted-foreground" aria-hidden="true" />
      ) : null}
      <h2>{model.title}</h2>
      <p role={model.kind === "failed" ? "alert" : undefined}>{model.body}</p>
      {model.detail === null ? null : (
        <p className="scient-latex-placeholder-note scient-latex-placeholder-detail">
          {model.detail}
        </p>
      )}
      {model.warning === null ? null : (
        <p className="scient-latex-placeholder-note">{model.warning}</p>
      )}
      {model.progressPercent === null ? null : (
        <div
          className="scient-latex-progress"
          role="progressbar"
          aria-label={gt`TinyTeX installation progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={model.progressPercent}
        >
          <div
            className="scient-latex-progress-fill"
            style={{ width: `${model.progressPercent}%` }}
          />
        </div>
      )}
      {model.actionLabel === null ? null : (
        <button
          type="button"
          className="scient-latex-setup-action"
          disabled={model.busy || props.disabled}
          onClick={props.onInstall}
        >
          {model.kind === "failed" ? <RotateCw className="size-3.5" aria-hidden="true" /> : null}
          {model.actionLabel}
        </button>
      )}
    </div>
  );
}
