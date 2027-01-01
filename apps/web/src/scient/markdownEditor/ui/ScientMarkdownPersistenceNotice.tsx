import type { Dispatch, SetStateAction, RefObject } from "react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { FileNotice, FileVersionReview, MissingFileNotice } from "../../fileSurfaces/FileNotice";
import { ChevronDown, ChevronUp, Copy, Download } from "lucide-react";
import { T, useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import {
  discardBlockedDraft,
  readBlockedDrafts,
  supportsBlockedDraft,
  type BlockedSourceCopy,
} from "../../latex/blockedSourceDraft";
import { isLatexManuscript } from "../../latex/latexManuscript";
import { isScientMarkdownDocumentPath } from "../markdownDocumentPaths";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import {
  documentFailureCode,
  documentFailurePlainReason,
  documentFailureReason,
} from "../persistence/documentFailureReason";
import {
  recoveryCopyFailureKind,
  type RecoveryCopyFailureKind,
} from "../persistence/markdownDraftCheckpoint";

// The same small number of same-name files the plain viewer offers inline.
const MAX_MISSING_FILE_CHOICES = 2;
const NO_MISSING_FILE_CHOICES: ReadonlyArray<string> = [];

/** What the notice says when the open document could not be re-read from disk. */
export interface MarkdownRefreshNoticeCopy {
  readonly title: string;
  readonly description: string;
}

/** The text can always leave, whatever is stopping the save: this asks where to put a copy. */
function saveTextCopy(relativePath: string, text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  link.download = relativePath.split("/").at(-1) ?? "document.txt";
  link.click();
  URL.revokeObjectURL(link.href);
}

/** Why recovery copies are not kept, in words that fit after "Couldn’t save:". */
function useRecoveryReason() {
  const gt = useGT();
  return (kind: RecoveryCopyFailureKind): string =>
    ({
      unavailable: gt`recovery storage isn’t available`,
      damaged: gt`this file’s recovery copy is damaged`,
      "unknown-format": gt`this file’s recovery copy is from another version of Scient`,
      owned: gt`this file is open in another window`,
      unreviewed: gt`reopen this file to review its recovery copy`,
      "too-large": gt`this file is too large for a recovery copy`,
      full: gt`recovery storage is full`,
    })[kind];
}

const noRecoveryStatus = () => null;

/** Routine persistence is silent. Only an actionable episode is announced. */
export function ScientMarkdownPersistenceNotice(props: Parameters<typeof PersistenceNotice>[0]) {
  const { persistence } = props;
  return (
    <>
      <PersistenceNotice {...props} />
      {supportsBlockedDraft(persistence.target.relativePath) ? (
        <BlockedDraftNotice
          key={projectFileOperationKey(persistence.target)}
          persistence={persistence}
          returnToSource={props.returnToSource}
        />
      ) : null}
    </>
  );
}

// The choice buttons live in a portal. Find the panel from the notice itself
// and move focus before removing either the button or the Review trigger.
function useVersionReview(returnToSource: (() => boolean) | undefined, usePanel: boolean) {
  const notice = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const movedFocus = useRef(false);
  return {
    notice,
    popover: {
      open,
      onOpenChange(next: boolean) {
        if (next) movedFocus.current = false;
        setOpen(next);
      },
      finalFocus: () => !movedFocus.current,
    },
    choose(restoreCaret = true) {
      movedFocus.current = restoreCaret && !!returnToSource?.();
      const panel = notice.current?.closest<HTMLElement>("[data-workspace-area]");
      if (!movedFocus.current && usePanel) {
        panel?.focus({ preventScroll: true });
        movedFocus.current = !!panel && panel.ownerDocument.activeElement === panel;
      }
      setOpen(false);
      return panel;
    },
  };
}

function BlockedDraftNotice({
  persistence,
  returnToSource,
}: {
  persistence: MarkdownPersistenceLease;
  returnToSource: (() => boolean) | undefined;
}) {
  const [copies, setCopies] = useState<BlockedSourceCopy[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only a released window lock allows reading a persisted copy
  useEffect(() => {
    let current = true;
    void readBlockedDrafts(persistence.target).then((value) => {
      if (current) setCopies(value);
    });
    return () => {
      current = false;
    };
  }, [persistence]);
  return copies.map((copy) => (
    <BlockedDraftReview
      key={copy.key}
      copy={copy}
      returnToSource={returnToSource}
      persistence={persistence}
      onDiscard={() => {
        setCopies((all) => all.filter((item) => item !== copy));
      }}
    />
  ));
}

function BlockedDraftReview({
  persistence,
  copy,
  returnToSource,
  onDiscard,
}: {
  persistence: MarkdownPersistenceLease;
  copy: BlockedSourceCopy;
  returnToSource: (() => boolean) | undefined;
  onDiscard: () => void;
}) {
  const gt = useGT();
  const review = useVersionReview(returnToSource, true);
  const snapshot = useSyncExternalStore(persistence.subscribe, persistence.getSnapshot);
  return (
    <FileNotice ref={review.notice} info label={gt`Earlier edits available`}>
      <FileVersionReview
        reviewDocumentId={persistence.documentId}
        {...review.popover}
        draft={snapshot.draftSource}
        other={copy.source}
        otherLabel={gt`Earlier version`}
      >
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            if (!discardBlockedDraft(copy)) return;
            review.choose();
            onDiscard();
          }}
        >
          <T>Discard</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => saveTextCopy(persistence.target.relativePath, copy.source)}
        >
          <T>Save a copy</T>
        </Button>
      </FileVersionReview>
    </FileNotice>
  );
}

function PersistenceNotice({
  persistence,
  refreshCopy: givenRefreshCopy,
  missingFileChoices = NO_MISSING_FILE_CHOICES,
  onOpenFile,
  onReturnToRich,
  returnToSource,
}: {
  readonly persistence: MarkdownPersistenceLease;
  /** Names why the last refresh read failed, when the operating system said. */
  readonly refreshCopy?: MarkdownRefreshNoticeCopy;
  /**
   * Workspace files a missing path may have meant, given only when the file
   * is missing; each opens as another document.
   */
  readonly missingFileChoices?: ReadonlyArray<string>;
  readonly onOpenFile?: (relativePath: string) => void;
  readonly onReturnToRich?: () => void;
  readonly returnToSource?: (() => boolean) | undefined;
}) {
  const gt = useGT();
  const refreshCopy = givenRefreshCopy ?? {
    title: gt`This file couldn’t be refreshed`,
    description: gt`Scient could not check the latest disk version. The last confirmed version is still open. Retry to check it again.`,
  };
  const snapshot = useSyncExternalStore(persistence.subscribe, persistence.getSnapshot);
  const pendingInput = useSyncExternalStore(persistence.subscribe, persistence.getPendingInput);
  const recoveryStatus = useSyncExternalStore(
    persistence.subscribe,
    persistence.getRecoveryCopyStatus ?? noRecoveryStatus,
  );
  const recoveryReason = useRecoveryReason();
  const titleId = useId();
  const regionRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const previousIssue = useRef<string | null>(null);
  // The earlier version retained by a previous choice doesn't protect the
  // current edits when a second conflict blocks publication.
  const sourceConflict =
    snapshot.conflict !== null && supportsBlockedDraft(persistence.target.relativePath);
  const issue = pendingInput
    ? "input"
    : snapshot.currentMissing
      ? "missing-current"
      : snapshot.error
        ? snapshot.pending && !snapshot.restoredDraft
          ? "failure"
          : "refresh"
        : // Unsaved text with no recovery copy behind it: said once, until copies resume.
          recoveryStatus !== null &&
            !persistence.hasBlockedDraft?.() &&
            snapshot.pending &&
            (sourceConflict || (!snapshot.restoredDraft && snapshot.recoverySource === null))
          ? "unprotected"
          : null;
  const failed = issue === "failure";
  const paused = failed && snapshot.savePaused;
  const recoveryKind = failed ? recoveryCopyFailureKind(snapshot.error) : null;
  const plainReason = failed
    ? (documentFailurePlainReason(snapshot.error) ??
      (recoveryKind === null ? null : recoveryReason(recoveryKind)))
    : null;
  // A plain reason is read only for a failed save.
  const title =
    issue === "input"
      ? gt`Finish your edit in Rich`
      : issue === "missing-current"
        ? gt`This file is no longer on disk`
        : issue === "refresh"
          ? refreshCopy.title
          : issue === "unprotected" && recoveryStatus !== null
            ? gt`Changes aren’t backed up: ${{ reason: recoveryReason(recoveryStatus) }}`
            : plainReason
              ? gt`Couldn’t save: ${{ reason: plainReason }}`
              : gt`Couldn’t save`;
  const choices =
    issue === "refresh" && onOpenFile ? missingFileChoices.slice(0, MAX_MISSING_FILE_CHOICES) : [];

  const reason =
    issue === "failure" || issue === "refresh" ? documentFailureReason(snapshot.error) : null;
  const code = reason === null ? null : documentFailureCode(snapshot.error);
  // Technical facts stay out of the sentence and are only for bug reports.
  const details = [reason, code ? gt`Code: ${{ code }}` : null].filter(
    (line): line is string => line !== null,
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Names the exact text last copied, so different details never read as copied.
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const detailsText = details.join("\n");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets notice details when the persistence issue changes
  useEffect(() => {
    if (issue === previousIssue.current) return;
    previousIssue.current = issue;

    setReviewError(null);
    setDetailsOpen(false);
  }, [issue]);

  const description =
    issue === "input"
      ? gt`It isn’t saved yet. Fix or undo it there before using Source.`
      : issue === "missing-current"
        ? gt`Your text is still here and hasn’t been saved anywhere.`
        : issue === "refresh"
          ? refreshCopy.description
          : issue === "unprotected"
            ? gt`Your text is still here. Save a copy to keep it safe.`
            : paused || snapshot.attention
              ? gt`Your changes are still here.`
              : gt`Your text is still here, and Scient keeps trying.`;

  const run = (operation: () => Promise<boolean>) =>
    createPersistenceNoticeOperation({ regionRef, setBusy })(operation);

  const versionNotice = () => {
    // Markdown settles a conflict by itself, and a LaTeX paper asks in its own surface.
    const { relativePath } = persistence.target;
    if (snapshot.conflict && isLatexManuscript(relativePath)) return null;
    const held = !isScientMarkdownDocumentPath(relativePath) ? snapshot.conflict : null;
    const restored = snapshot.restoredDraft || held !== null;
    const other = restored
      ? (snapshot.conflict?.externalSource ?? snapshot.baselineSource)
      : snapshot.recoverySource;
    if (other === null) return null;
    return (
      <DocumentVersionNotice
        key={
          restored ? (snapshot.conflict?.externalRevision ?? snapshot.baselineRevision) : "recovery"
        }
        persistence={persistence}
        other={other}
        restored={restored}
        held={held?.externalRevision}
        returnToSource={returnToSource}
        draft={snapshot.draftSource}
        elsewhere={snapshot.recoveryFromElsewhere}
      />
    );
  };
  if (!issue) return versionNotice();
  return (
    <div
      ref={regionRef}
      role="region"
      aria-labelledby={issue === "missing-current" ? undefined : titleId}
      aria-label={issue === "missing-current" ? title : undefined}
      data-tone="warning"
      className="@container/notice min-w-0 shrink-0 bg-card scient-reading-micro text-foreground"
    >
      {/* A failed recovery copy must not hide the bibliography conflict choices. */}
      {issue === "unprotected" && sourceConflict ? versionNotice() : null}
      {issue === "missing-current" ? (
        <MissingFileNotice
          disabled={
            busy || snapshot.inFlight || snapshot.reading || snapshot.publicationIntent !== null
          }
          error={reviewError}
          onRecreate={() =>
            void run(async () => {
              const created = await persistence.recreateMissingCurrent();
              if (!created) setReviewError(gt`Couldn’t create the file. Check the folder.`);
              return created;
            })
          }
        />
      ) : (
        <FileNotice id={titleId} label={title} detail={description}>
          {paused ? (
            <Button
              size="xs"
              disabled={busy}
              onClick={() => void run(() => persistence.flushNow())}
            >
              <T>Retry</T>
            </Button>
          ) : null}
          {issue === "input" ? (
            onReturnToRich ? (
              <Button size="xs" onClick={onReturnToRich}>
                <T>Return to Rich</T>
              </Button>
            ) : null
          ) : issue === "failure" || issue === "unprotected" ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => saveTextCopy(persistence.target.relativePath, snapshot.draftSource)}
            >
              {paused && <Download aria-hidden="true" className="size-3 @sm/notice:hidden" />}
              <span className={paused ? "@max-sm/notice:sr-only" : undefined}>
                <T>Save a copy</T>
              </span>
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void run(() => persistence.refresh())}
            >{gt`Retry read`}</Button>
          )}
          {details.length > 0 || choices.length > 0 ? (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              <span className={paused ? "@max-sm/notice:sr-only" : undefined}>
                <T context="button, shows technical details">Details</T>
              </span>
              {detailsOpen ? (
                <ChevronUp className="size-3" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-3" aria-hidden="true" />
              )}
            </Button>
          ) : null}
        </FileNotice>
      )}
      {detailsOpen && choices.length > 0 ? (
        <div className="flex flex-wrap gap-1 p-2">
          {" "}
          {choices.map((choice) => (
            <Button
              key={choice}
              size="xs"
              variant="outline"
              className="max-w-48"
              title={gt`Open ${{ file: choice }}`}
              onClick={() => onOpenFile?.(choice)}
            >
              <span className="truncate">{choice}</span>
            </Button>
          ))}
        </div>
      ) : null}
      {detailsOpen && details.length > 0 ? (
        <div className="flex flex-col items-start gap-1.5 px-3 pb-2 ps-9">
          <pre
            className="w-full overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono text-muted-foreground"
            data-persistence-reason={reason !== null || undefined}
          >
            {detailsText}
          </pre>
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              void navigator.clipboard?.writeText(detailsText).then(
                () => setCopiedText(detailsText),
                () => setCopiedText(null),
              )
            }
          >
            <Copy className="size-3" aria-hidden="true" />
            {copiedText === detailsText ? gt`Copied` : gt`Copy details`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function DocumentVersionNotice({
  persistence,
  other,
  restored,
  held,
  returnToSource,
  draft,
  elsewhere,
}: {
  persistence: MarkdownPersistenceLease;
  other: string;
  restored: boolean;
  /** The file's revision, when it is this session's own typing that waits for the choice. */
  held: string | undefined;
  returnToSource: (() => boolean) | undefined;
  draft: string;
  elsewhere: boolean;
}) {
  const gt = useGT();
  const review = useVersionReview(
    restored ? returnToSource : undefined,
    restored || supportsBlockedDraft(persistence.target.relativePath),
  );
  const label = restored
    ? gt`File changed on disk`
    : elsewhere
      ? gt`Your version was saved.`
      : gt`Earlier edits available`;
  return (
    <FileNotice
      ref={review.notice}
      info
      label={label}
      detail={
        held !== undefined
          ? undefined
          : restored
            ? gt`This is an unsaved draft, and the file has changed since.`
            : elsewhere
              ? gt`This file also changed elsewhere. Your version was saved.`
              : gt`Your earlier edits can still be restored.`
      }
    >
      <FileVersionReview
        reviewDocumentId={persistence.documentId}
        {...review.popover}
        draft={draft}
        other={other}
        otherLabel={restored ? gt`On disk now` : gt`Earlier version`}
      >
        {restored ? (
          <>
            <Button
              size="xs"
              variant="ghost"
              onClick={async () => {
                // Do not let a key reach the old draft during the disk read.
                const panel = review.choose(false);
                const applied = await (held === undefined
                  ? persistence.resolveRestoredDraft("file")
                  : persistence.resolveWithDisk(held));
                if (
                  held !== undefined &&
                  applied &&
                  panel &&
                  panel.ownerDocument.activeElement === panel
                )
                  returnToSource?.();
              }}
            >
              <T>Use the file</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                review.choose();
                void (held === undefined
                  ? persistence.resolveRestoredDraft("keep")
                  : persistence.resolveWithLocal(held));
              }}
            >
              <T>Keep my draft</T>
            </Button>
          </>
        ) : (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              review.choose();
              persistence.restoreRecovery();
            }}
          >
            {elsewhere
              ? gt`Use the other version`
              : gt({ context: "button, restores earlier edits" })`Restore`}
          </Button>
        )}
      </FileVersionReview>
    </FileNotice>
  );
}

function createPersistenceNoticeOperation({
  regionRef,
  setBusy,
}: {
  regionRef: RefObject<HTMLDivElement | null>;
  setBusy: Dispatch<SetStateAction<boolean>>;
}) {
  return async (operation: () => Promise<boolean>) => {
    // The window the notice is drawn in, which can be a popped-out thread's.
    const doc = regionRef.current?.ownerDocument ?? document;
    const focusWasInNotice = regionRef.current?.contains(doc.activeElement) ?? false;
    const surface = regionRef.current?.parentElement;
    setBusy(true);
    try {
      await operation();
    } finally {
      setBusy(false);
      // Only restore focus when the user's action removed its focused control.
      if (focusWasInNotice)
        requestAnimationFrame(() => {
          if (doc.activeElement !== doc.body && doc.activeElement?.isConnected) return;
          const editor =
            surface?.querySelector<HTMLElement>(
              ".scient-markdown-workspace [contenteditable='true']",
            ) ??
            surface
              ?.querySelector("diffs-container")
              ?.shadowRoot?.querySelector<HTMLElement>("[data-content][contenteditable]");
          editor?.focus({ preventScroll: true });
        });
    }
  };
}
