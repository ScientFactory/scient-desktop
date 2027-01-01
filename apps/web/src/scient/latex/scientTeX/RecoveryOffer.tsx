import { useState } from "react";
import { LatexVisualRecoveryBar } from "../LatexVisualRecovery";
import { T, useGT, Var } from "gt-react";
import {
  compareRecoveredSource,
  isRecoveryUnstored,
  type LatexVisualRecovery,
} from "./visualRecovery";
const displayLines = (lines: readonly string[]) =>
  lines.map((line) => line.replace(/\r$/u, "") || " ").join("\n");

interface Props {
  readonly recovery: LatexVisualRecovery;
  /** The file as the editor currently shows it. */
  readonly currentSource: string;
  /** False for a document assembled from several files: it cannot be replaced in one save. */
  readonly applicable: boolean;
  readonly disabled: boolean;
  /** Replace the compared file with the recovered work. False when nothing was replaced. */
  readonly onApply: (comparedSource: string) => boolean;
  readonly onDiscard: () => void;
  /** Read retained writing again once storage has room. Absent when there is nothing to retry. */
  readonly onRetry?: (() => void) | undefined;
}

// Keep the compared revision and the explicit source diff inside the document adapter.
export function RecoveryOffer({ recovery, currentSource, onApply, ...controls }: Props) {
  const gt = useGT();
  const [comparison, setComparison] = useState<string | null>(null);
  const open = comparison !== null;
  const changed = open && comparison !== currentSource;
  const differences =
    open && recovery.source !== null ? compareRecoveredSource(currentSource, recovery.source) : [];
  const convertible = recovery.source !== null;
  return (
    <LatexVisualRecoveryBar
      {...controls}
      parked={!!recovery.parked}
      unstored={isRecoveryUnstored(recovery)}
      convertible={convertible}
      hasDifferences={differences.length > 0}
      open={open}
      changed={changed}
      onToggle={() => setComparison(open ? null : currentSource)}
      onApply={() => comparison !== null && !changed && onApply(comparison)}
      onCopy={async () => {
        await navigator.clipboard.writeText(recovery.text);
      }}
    >
      {open &&
        (!convertible ? (
          <pre aria-label={gt`Recovered writing`}>{recovery.text}</pre>
        ) : differences.length === 0 ? (
          <p>
            <T>No differences from the file.</T>
          </p>
        ) : (
          <ol aria-label={gt`Differences between the file and the recovered changes`}>
            {differences.map((difference) => (
              <li key={difference.line}>
                <span className="scient-latex-visual-recovery-line">
                  <T>
                    Line <Var>{difference.line}</Var>
                  </T>
                </span>
                {difference.current.length > 0 ? (
                  <pre data-side="current">
                    <span className="sr-only">
                      <T>File:</T>{" "}
                    </span>
                    {displayLines(difference.current)}
                  </pre>
                ) : null}
                {difference.recovered.length > 0 ? (
                  <pre data-side="recovered">
                    <span className="sr-only">
                      <T>Recovered:</T>{" "}
                    </span>
                    {displayLines(difference.recovered)}
                  </pre>
                ) : null}
              </li>
            ))}
          </ol>
        ))}
    </LatexVisualRecoveryBar>
  );
}
