import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FileCitation } from "@t3tools/contracts/fileCitations";
import { MarkdownSourceSurface, useFileLineReveal } from "~/components/files/FilePreviewPanel";
import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";
import { toastManager } from "~/components/ui/toast";
import { Button } from "~/components/ui/button";
import { FileNotice } from "../fileSurfaces/FileNotice";
import { StaticTextFileSurface } from "../fileSurfaces/StaticTextFileSurface";
import { isLatexManuscript } from "./latexManuscript";
import { latexSourceRevealRange } from "./latexSourceRevealRange";
import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import { ScientMarkdownPersistenceNotice } from "../markdownEditor/ui/ScientMarkdownPersistenceNotice";
import { useMarkdownPersistenceLease } from "../markdownEditor/persistence/useMarkdownPersistenceLease";
import { resolveLatexCitationSource } from "./latexVisualSelection";
import { sourcePositionFromPointerEvent } from "./latexSourceNavigation";
import { useLatexSourceCitationOpen, type LatexCitationOpener } from "./useLatexCitationOpener";
import { msg, T, useGT } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

export interface LatexVisualSourceReveal {
  readonly path: string;
  readonly requestId: number;
  readonly line?: number;
  readonly from?: number;
  readonly to?: number;
  readonly citation?: FileCitation;
  readonly source?: string;
  readonly rootRelativePath?: string;
  readonly precise?: boolean;
  readonly column?: number | null;
  readonly selectedText?: string;
  /** PDF coordinates belong only to this admitted, unedited source revision. */
  readonly sourceRevision?: string;
}

/** What the file in the pane says about its saving. A paper's choice is made where it is open. */
export function LinkedSourceNotice(props: {
  lease: MarkdownPersistenceLease;
  returnToSource?: () => boolean;
  onOpenFile: (path: string) => void;
}) {
  const gt = useGT();
  const { lease } = props;
  const { conflict } = useSyncExternalStore(lease.subscribe, lease.getSnapshot);
  const path = lease.target.relativePath;
  return (
    <>
      <ScientMarkdownPersistenceNotice persistence={lease} returnToSource={props.returnToSource} />
      {conflict && isLatexManuscript(path) ? (
        <FileNotice info label={gt`File changed on disk`}>
          <Button size="xs" variant="outline" onClick={() => props.onOpenFile(path)}>
            <T>Open file in Source</T>
          </Button>
        </FileNotice>
      ) : null}
    </>
  );
}

/** Reveal source in Split without replacing or focusing the preview. */
export function LatexVisualSourcePane(
  props: Pick<
    Parameters<typeof MarkdownSourceSurface>[0],
    | "environmentId"
    | "cwd"
    | "composerDraftTarget"
    | "resolvedTheme"
    | "wordWrap"
    | "threadRef"
    | "onCite"
    | "onEditorChange"
    | "onSessionEdit"
    | "isReplaying"
    | "nativeHistoryGeneration"
  > & {
    returnToSource: () => boolean;
    reveal: LatexVisualSourceReveal;
    onNavigateVisual?: ((source: string, line: number) => void) | undefined;
    /** Opens a citation's source on Command-click (Control-click); null when it cannot. */
    citationOpener: LatexCitationOpener | null;
    /**
     * Opens the shown file as the selected one. Given only when it is another file: its save
     * notice then has no other place, and a choice about it is made there.
     */
    onOpenFile?: ((path: string) => void) | undefined;
  },
) {
  const gt = useGT();
  const { citationOpener, onOpenFile, returnToSource, ...surfaceProps } = props;
  const { environmentId, cwd, reveal } = props;
  const query = useProjectFileQuery(environmentId, cwd, reveal.path);
  const target = { environmentId, cwd, relativePath: reveal.path };
  const { lease, snapshot, admissionError } = useMarkdownPersistenceLease({
    target,
    authoritativeSnapshot: query.authoritativeData,
  });
  const disk = query.authoritativeData;
  const source =
    snapshot?.draftSource ?? (disk?.readOnly || disk?.truncated ? disk.contents : undefined);
  const compiledRevealCurrent =
    reveal.sourceRevision === undefined ||
    (disk?.revision === reveal.sourceRevision &&
      !disk.truncated &&
      !query.isPending &&
      query.readError === null &&
      (lease !== null || disk.readOnly) &&
      (snapshot === null ||
        (!snapshot.pending &&
          !snapshot.reading &&
          !snapshot.currentMissing &&
          !snapshot.editingBlocked &&
          snapshot.error === null &&
          snapshot.conflict === null &&
          snapshot.baselineRevision === reveal.sourceRevision &&
          snapshot.draftSource === snapshot.baselineSource)));
  const [rejectedCompiledReveal, setRejectedCompiledReveal] = useState<number | null>(null);
  // Once a settled read refuses the compiled position, this reveal stays refused.
  if (
    reveal.sourceRevision !== undefined &&
    disk !== null &&
    !query.isPending &&
    !snapshot?.reading &&
    (lease !== null || disk.readOnly) &&
    !compiledRevealCurrent &&
    rejectedCompiledReveal !== reveal.requestId
  )
    setRejectedCompiledReveal(reveal.requestId);
  const revealCurrent = compiledRevealCurrent && rejectedCompiledReveal !== reveal.requestId;
  const range =
    source === undefined || !revealCurrent
      ? null
      : reveal.citation
        ? resolveLatexCitationSource(source, reveal.citation)
        : latexSourceRevealRange(source, reveal);
  const line =
    source !== undefined && range
      ? source.slice(0, range.from).split("\n").length
      : (reveal.line ?? reveal.citation?.startLine ?? null);
  const endLine =
    source !== undefined && range
      ? source.slice(0, Math.max(range.from, range.to - 1)).split("\n").length
      : line;
  const [dismissedRequest, setDismissedRequest] = useState<number | null>(null);
  const navigationMarked =
    revealCurrent && !reveal.citation && dismissedRequest !== reveal.requestId;
  const { onPostRender: fileLineReveal } = useFileLineReveal(
    reveal.path,
    reveal.citation || navigationMarked ? line : null,
    reveal.requestId,
    reveal.citation,
    !!reveal.citation,
  );
  const selectionReveal =
    navigationMarked && range && source !== undefined
      ? { source, ...range, requestId: reveal.requestId }
      : undefined;
  const dismissNavigation = () => {
    if (!reveal.citation) setDismissedRequest(reveal.requestId);
  };
  const sourceCitation = useLatexSourceCitationOpen(
    citationOpener,
    () => lease?.getSnapshot().draftSource ?? source,
  );
  const warned = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts an imperative warning toast when a citation reveal cannot be located in the current source
  useEffect(() => {
    if (source === undefined || !reveal.citation || range || warned.current === reveal.requestId)
      return;
    warned.current = reveal.requestId;
    toastManager.add({
      type: "warning",
      title: m(msg("The quoted source has changed")),
      description: m(
        msg(
          "Showing its recorded source line. The saved quote is unchanged; its exact location could not be verified.",
        ),
      ),
    });
  }, [source, reveal, range]);
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onPointerDownCapture={sourceCitation.onPointerDown}
      onMouseDownCapture={sourceCitation.onMouseDown}
      onClickCapture={(event) => {
        sourceCitation.onClick(event);
        // After the press: redrawn during it, the rows lose the text the browser puts its caret
        // in, and keys typed before the next frame go nowhere.
        dismissNavigation();
      }}
      onKeyDownCapture={dismissNavigation}
      onDoubleClickCapture={(event) => {
        const position = sourcePositionFromPointerEvent(event);
        const currentSource = lease?.getSnapshot().draftSource ?? source;
        if (position && currentSource !== undefined)
          props.onNavigateVisual?.(currentSource, position.line);
      }}
    >
      {lease && onOpenFile ? (
        <LinkedSourceNotice lease={lease} onOpenFile={onOpenFile} returnToSource={returnToSource} />
      ) : null}
      {lease ? (
        <MarkdownSourceSurface
          {...surfaceProps}
          persistence={lease}
          relativePath={reveal.path}
          revealRequestId={reveal.requestId}
          onPostRender={fileLineReveal("virtualizer")}
          retainSelectionOnBlur
          sourceSelectionReveal={selectionReveal}
          activeLineRange={
            line && endLine && reveal.citation ? { start: line, end: endLine } : null
          }
          citationReveal={reveal.citation}
          citationRootRelativePath={
            reveal.citation?.latex?.rootRelativePath ?? reveal.rootRelativePath
          }
        />
      ) : query.authoritativeData &&
        (query.authoritativeData.readOnly || query.authoritativeData.truncated) ? (
        <StaticTextFileSurface
          threadRef={props.threadRef}
          onCite={props.onCite}
          contents={query.authoritativeData.contents}
          cwd={cwd}
          relativePath={reveal.path}
          resolvedTheme={props.resolvedTheme}
          wordWrap={props.wordWrap}
          onPostRender={fileLineReveal("virtualizer")}
        />
      ) : (
        <div role="status" className="p-3 text-sm text-muted-foreground">
          {query.error ??
            (admissionError ? gt`Could not open the source file.` : gt`Opening source…`)}
        </div>
      )}
    </div>
  );
}
