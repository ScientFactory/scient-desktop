import { useState } from "react";

import { ScientTooltip } from "~/scient/presentation/ScientTooltip";

import { T, useGT } from "gt-react";
import type { ReactNode } from "react";
interface Props {
  readonly children: ReactNode;
  readonly parked: boolean;
  readonly unstored: boolean;
  readonly convertible: boolean;
  readonly hasDifferences: boolean;
  readonly open: boolean;
  readonly changed: boolean;
  readonly onToggle: () => void;
  readonly onCopy: () => Promise<void>;
  /** False for a document assembled from several files: it cannot be replaced in one save. */
  readonly applicable: boolean;
  readonly disabled: boolean;
  /** Replace the compared file with the recovered work. False when nothing was replaced. */
  readonly onApply: () => boolean;
  readonly onDiscard: () => void;
  /** Read retained writing again once storage has room. Absent when there is nothing to retry. */
  readonly onRetry?: (() => void) | undefined;
}

/**
 * Unsaved work found when the document opened, shown as one line in the
 * editor's footer. The file changes only after the user has opened the
 * comparison and chosen the recovered version there.
 */
export function LatexVisualRecoveryBar({
  children,
  parked,
  unstored,
  convertible,
  hasDifferences,
  open,
  changed,
  onToggle,
  onCopy,
  applicable,
  disabled,
  onApply,
  onDiscard,
  onRetry,
}: Props) {
  const gt = useGT();
  const [copyFailed, setCopyFailed] = useState(false);
  const [notApplied, setNotApplied] = useState(false);
  // The footer has no other place that says why typing does nothing.
  const message = convertible
    ? unstored
      ? gt`Unsaved changes · keep this document open`
      : parked
        ? gt`Unsaved changes`
        : gt`Unsaved changes · editing paused`
    : unstored
      ? gt`Unsaved text · keep this document open`
      : parked
        ? gt`Unsaved text`
        : gt`Unsaved text · editing paused`;
  const detail = unstored
    ? gt`This copy could not be stored on this device. It is lost if the document is closed before you use or discard it.`
    : !convertible
      ? gt`This writing can't be placed in the file automatically. View it and copy what you need.`
      : !applicable
        ? gt`This document has several files. Compare and copy what you need.`
        : parked
          ? gt`Found from an earlier session. Compare to use or discard them.`
          : gt`Found from an earlier session. Editing resumes once you use or discard them.`;
  const shown = notApplied ? gt`${{ status: message }} · not applied, compare again` : message;
  const toggle = () => {
    onToggle();
    setNotApplied(false);
    setCopyFailed(false);
  };
  return (
    <div className="scient-latex-visual-recovery" role="status">
      <ScientTooltip content={detail}>
        <span className="scient-latex-visual-recovery-message">{shown}</span>
      </ScientTooltip>
      <button
        type="button"
        data-wide=""
        // The button keeps the width of its longer label, so Discard never moves.
        data-closed-label={convertible ? gt`Compare` : gt({ context: "verb" })`View`}
        aria-expanded={open}
        onClick={toggle}
      >
        {open ? gt`Hide` : convertible ? gt`Compare` : gt({ context: "verb" })`View`}
      </button>
      {onRetry ? (
        <button type="button" data-wide="" onClick={onRetry}>
          <T>Retry</T>
        </button>
      ) : null}
      <button type="button" data-wide="" disabled={changed} onClick={onDiscard}>
        <T>Discard</T>
      </button>
      {/* In a narrow footer the line is one action, and Discard moves into the comparison. */}
      <ScientTooltip content={detail}>
        <button type="button" data-compact="" aria-expanded={open} onClick={toggle}>
          {/* Whole words: where there is no room, later words drop out of sight. */}
          {shown.split(" ").map((word, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- words of one short label, in order.
            <span key={index}>{index === 0 ? word : ` ${word}`}</span>
          ))}
        </button>
      </ScientTooltip>
      {open ? (
        <div className="scient-latex-visual-recovery-panel">
          {children}
          {changed && (
            <p role="alert">
              <T>The source changed. Close and reopen this comparison before choosing a version.</T>
            </p>
          )}
          {copyFailed && (
            <p role="alert">
              <T>Copy failed. Select the recovered text and copy it manually.</T>
            </p>
          )}
          <div className="scient-latex-visual-recovery-actions">
            {hasDifferences ? (
              <span className="scient-latex-visual-recovery-legend" aria-hidden="true">
                <span data-side="current">
                  <T context="file version in a comparison">File</T>
                </span>
                <span data-side="recovered">
                  <T context="recovered version in a comparison">Recovered</T>
                </span>
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => {
                void onCopy().then(
                  () => setCopyFailed(false),
                  () => setCopyFailed(true),
                );
              }}
            >
              <T>Copy</T>
            </button>
            {onRetry ? (
              <button type="button" data-compact="" onClick={onRetry}>
                <T>Retry</T>
              </button>
            ) : null}
            <button type="button" data-compact="" disabled={changed} onClick={onDiscard}>
              <T>Discard</T>
            </button>
            {applicable && hasDifferences ? (
              <button
                type="button"
                data-primary=""
                disabled={disabled || changed}
                onClick={() => setNotApplied(!onApply())}
              >
                <T>Use recovered</T>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
