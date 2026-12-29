import { T, useGT } from "gt-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { ScientSourceDetailResult } from "@t3tools/contracts/scientSources";
import {
  $convertFromMarkdownString,
  $convertToMarkdownString,
  BOLD_ITALIC_STAR,
  BOLD_STAR,
  ITALIC_STAR,
} from "@lexical/markdown";
import { LexicalComposer, type InitialConfigType } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { StickyNote, X } from "lucide-react";
import {
  $getSelection,
  $getRoot,
  $isRangeSelection,
  FORMAT_TEXT_COMMAND,
  type EditorState,
  type LexicalEditor,
  type TextFormatType,
} from "lexical";
import {
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { cn, randomUUID } from "~/lib/utils";

import ChatMarkdown from "../../components/ChatMarkdown";
import { Button } from "../../components/ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { ScientTooltip } from "../presentation/ScientTooltip";
import { ProjectNoteHistory } from "./ProjectNoteHistory";

const NOTE_AUTOSAVE_DELAY_MS = 600;
const NOTE_MAX_LENGTH = 100_000;

type NoteStatus = "saved" | "pending" | "saving" | "conflict" | "error";
const NOTE_EDITOR_SYNC_TAG = "scient-source-note-external-sync";
const NOTE_MARKDOWN_TRANSFORMERS = [BOLD_ITALIC_STAR, BOLD_STAR, ITALIC_STAR];

/**
 * Lexical reads `\_`, `` \` ``, `\~` and `\\` as the bare character and writes each such
 * character back escaped, so one edit would rewrite the Markdown of the whole note. Escaped
 * on the way in and unescaped on the way out, a note is shown and saved as it was written.
 */
function noteMarkdownForEditor(note: string): string {
  return note.replace(/[\\_`~]/gu, "\\$&");
}

function noteMarkdownFromEditor(markdown: string): string {
  return markdown.replace(/\\([\\*_`~])/gu, "$1");
}

interface SourceNoteFormats {
  readonly bold: boolean;
  readonly italic: boolean;
}

const EMPTY_SOURCE_NOTE_FORMATS: SourceNoteFormats = {
  bold: false,
  italic: false,
};

/** `note` is the source's note (this project's, on a personal Library); `personalNote` is "My note". */
type SourceNoteField = "note" | "personalNote";

function noteText(record: ScientSourceDetailResult, field: SourceNoteField): string {
  return record[field] ?? "";
}

/** `base` is the note this editor last saw saved; a project note only replaces that one. */
export interface SourceNoteSaveContext {
  readonly base: string | null;
  readonly session: string;
}

/** What every note save sends: the note it replaces, and the session that keeps one version. */
export const sourceNoteSaveCheck = (context: SourceNoteSaveContext) => ({
  expectedNote: context.base,
  noteSession: context.session,
});

type SourceNoteSave = (
  note: string | null,
  expectedRevision: number,
  context: SourceNoteSaveContext,
) => Promise<{ readonly outcome: string; readonly record: ScientSourceDetailResult }>;

function useSourceNoteState(input: {
  readonly record: ScientSourceDetailResult;
  readonly field: SourceNoteField;
  readonly storage?: "source" | "pin";
  readonly onSave: SourceNoteSave;
}) {
  const gt = useGT();
  const field = input.field;
  const [draft, setDraft] = useState(() => noteText(input.record, field));
  const [confirmed, setConfirmed] = useState(() => noteText(input.record, field));
  const [status, setStatus] = useState<NoteStatus>("saved");
  const [error, setError] = useState<string | null>(null);
  /** The note saved elsewhere when a save found it changed; the draft stays this editor's text. */
  const [savedElsewhere, setSavedElsewhere] = useState<string | null>(null);
  const [firstSession] = useState(() => randomUUID());
  /** A restore starts a new session, so it never replaces the checkpoint saved before it. */
  const sessionRef = useRef(firstSession);
  const recordRef = useRef(input.record);
  const draftRef = useRef(draft);
  const confirmedRef = useRef(confirmed);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const conflictRef = useRef(false);
  const onSaveRef = useRef(input.onSave);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps onSaveRef holding the latest save callback
  useLayoutEffect(() => {
    onSaveRef.current = input.onSave;
  }, [input.onSave]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles the remote note record into draft state when it changes
  useEffect(() => {
    recordRef.current = input.record;
    const remote = noteText(input.record, field);
    if (!conflictRef.current && remote === draftRef.current) {
      conflictRef.current = false;
      setSavedElsewhere(null);
      confirmedRef.current = remote;
      setConfirmed(remote);
      setStatus("saved");
      setError(null);
      return;
    }
    if (!conflictRef.current && draftRef.current === confirmedRef.current) {
      draftRef.current = remote;
      confirmedRef.current = remote;
      setDraft(remote);
      setConfirmed(remote);
      setStatus("saved");
      setError(null);
    }
  }, [input.record, field]);

  const persist = useStableCallback(async function persistNote() {
    if (savingRef.current || conflictRef.current) return;
    const submitted = draftRef.current;
    if (submitted === confirmedRef.current) return;

    const base = recordRef.current;
    savingRef.current = true;
    if (mountedRef.current) {
      setStatus("saving");
      setError(null);
    }
    let continueSaving = false;
    return await (async () => {
      const seen = confirmedRef.current;
      const result = await onSaveRef.current(submitted.trim() ? submitted : null, base.revision, {
        base: seen.trim() ? seen : null,
        session: sessionRef.current,
      });
      recordRef.current = result.record;
      const remote = noteText(result.record, field);
      const normalize = (text: string) => {
        if (input.storage === "pin") return text.trim();
        const lines = text.replace(/\r\n?/gu, "\n");
        return lines.trim() ? lines : "";
      };
      if (
        (result.outcome !== "updated" && result.outcome !== "unchanged") ||
        normalize(remote) !== normalize(submitted)
      ) {
        conflictRef.current = true;
        if (mountedRef.current) {
          setStatus("conflict");
          setSavedElsewhere(remote);
          setError(gt`This note changed elsewhere. Your text is preserved here.`);
        }
        return;
      }

      confirmedRef.current = remote;
      const draftUnchanged = draftRef.current === submitted;
      if (draftUnchanged) draftRef.current = remote;
      if (mountedRef.current) {
        setConfirmed(remote);
        if (draftUnchanged) setDraft(remote);
        setStatus(draftRef.current === remote ? "saved" : "pending");
      }
      continueSaving = !draftUnchanged;
    })()
      .catch(async () => {
        if (mountedRef.current) {
          setStatus("error");
          setError(gt`Note could not be saved. Keep typing or leave and return to retry.`);
        }
      })
      .finally(() => {
        savingRef.current = false;
        if (continueSaving && !conflictRef.current && draftRef.current !== confirmedRef.current) {
          void persistNote();
        }
      });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- autosaves the draft on a debounce timer
  useEffect(() => {
    if (draft === confirmed || status === "conflict" || status === "error") return;
    const timer = setTimeout(() => void persist(), NOTE_AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [confirmed, draft, persist, status]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists an unsaved note draft on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (draftRef.current !== confirmedRef.current) void persist();
    };
  }, [persist]);

  const change = (value: string) => {
    draftRef.current = value;
    setDraft(value);
    if (!conflictRef.current) {
      setStatus(value === confirmedRef.current ? "saved" : "pending");
      setError(null);
    }
  };

  /** After a conflict: save this editor's text over the note saved elsewhere, now that it was seen. */
  const keepMine = () => {
    if (savedElsewhere === null) return;
    confirmedRef.current = savedElsewhere;
    setConfirmed(savedElsewhere);
    setSavedElsewhere(null);
    conflictRef.current = false;
    change(draftRef.current);
    void persist();
  };

  /** After a conflict: take the note saved elsewhere and drop this editor's text. */
  const takeSaved = () => {
    if (savedElsewhere === null) return;
    conflictRef.current = false;
    draftRef.current = savedElsewhere;
    confirmedRef.current = savedElsewhere;
    setDraft(savedElsewhere);
    setConfirmed(savedElsewhere);
    setSavedElsewhere(null);
    setStatus("saved");
    setError(null);
  };

  /** An earlier version, saved as a new change over the note this editor last saw. */
  const restore = (value: string) => {
    sessionRef.current = randomUUID();
    change(value);
    void persist();
  };

  return {
    change,
    draft,
    error,
    flush: persist,
    keepMine,
    restore,
    savedElsewhere,
    status,
    takeSaved,
  } as const;
}

function NoteConflict(props: { readonly note: ReturnType<typeof useSourceNoteState> }) {
  if (props.note.status !== "conflict" || props.note.savedElsewhere === null) return null;
  return (
    <div className="space-y-1.5 rounded-md border border-border p-2">
      <p className="text-xs text-muted-foreground">
        <T>Saved elsewhere</T>
      </p>
      {props.note.savedElsewhere.trim() ? (
        <NotePreview value={props.note.savedElsewhere} />
      ) : (
        <p className="px-2 text-sm text-muted-foreground">
          <T>No note</T>
        </p>
      )}
      <div className="flex gap-1.5">
        <Button size="xs" variant="outline" onClick={props.note.keepMine}>
          <T>Keep mine</T>
        </Button>
        <Button size="xs" variant="ghost" onClick={props.note.takeSaved}>
          <T>Use saved</T>
        </Button>
      </div>
    </div>
  );
}

/** Notes save as you type, so only a failure earns a line. */
function NoteError(props: { readonly error: string | null }) {
  return props.error ? (
    <p className="text-xs text-destructive" role="alert">
      {props.error}
    </p>
  ) : null;
}

interface SourceNoteEditorHandle {
  readonly focusAtEnd: () => void;
  readonly format: (format: Extract<TextFormatType, "bold" | "italic">) => void;
}

function focusEditorAtEnd(editor: LexicalEditor): void {
  editor.update(
    () => {
      $getRoot().selectEnd();
    },
    { onUpdate: () => editor.focus() },
  );
}

function SourceNoteEditorBridge(props: {
  readonly autoFocus: boolean;
  readonly editorRef: RefObject<SourceNoteEditorHandle | null>;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onFormatChange: ((formats: SourceNoteFormats) => void) | undefined;
}) {
  const [editor] = useLexicalComposerContext();
  const acceptedValueRef = useRef(props.value);
  const onChangeRef = useRef(props.onChange);
  const onFormatChangeRef = useRef(props.onFormatChange);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps onChange and onFormatChange refs holding the latest callbacks
  useLayoutEffect(() => {
    onChangeRef.current = props.onChange;
    onFormatChangeRef.current = props.onFormatChange;
  }, [props.onChange, props.onFormatChange]);

  useImperativeHandle(
    props.editorRef,
    () => ({
      focusAtEnd: () => focusEditorAtEnd(editor),
      format: (format) => {
        editor.dispatchCommand(FORMAT_TEXT_COMMAND, format);
        editor.focus();
      },
    }),
    [editor, props.editorRef],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs external value changes into the Lexical editor as markdown
  useEffect(() => {
    if (props.value === acceptedValueRef.current) return;
    acceptedValueRef.current = props.value;
    editor.update(
      () => {
        $convertFromMarkdownString(
          noteMarkdownForEditor(props.value),
          NOTE_MARKDOWN_TRANSFORMERS,
          undefined,
          true,
        );
      },
      { tag: NOTE_EDITOR_SYNC_TAG },
    );
  }, [editor, props.value]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the Lexical editor at the end when autoFocus is set
  useEffect(() => {
    if (props.autoFocus) focusEditorAtEnd(editor);
  }, [editor, props.autoFocus]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes active selection formats from the Lexical editor's update listener
  useEffect(() => {
    const publishActiveFormats = (editorState: EditorState) => {
      editorState.read(() => {
        const selection = $getSelection();
        onFormatChangeRef.current?.(
          $isRangeSelection(selection)
            ? {
                bold: selection.hasFormat("bold"),
                italic: selection.hasFormat("italic"),
              }
            : EMPTY_SOURCE_NOTE_FORMATS,
        );
      });
    };

    publishActiveFormats(editor.getEditorState());
    return editor.registerUpdateListener(({ editorState }) => {
      publishActiveFormats(editorState);
    });
  }, [editor]);

  const handleChange = (editorState: EditorState, _editor: unknown, tags: Set<string>) => {
    if (tags.has(NOTE_EDITOR_SYNC_TAG)) return;
    const next = noteMarkdownFromEditor(
      editorState.read(() => $convertToMarkdownString(NOTE_MARKDOWN_TRANSFORMERS, undefined, true)),
    );
    if (next.length > NOTE_MAX_LENGTH) {
      editor.update(
        () => {
          $convertFromMarkdownString(
            noteMarkdownForEditor(acceptedValueRef.current),
            NOTE_MARKDOWN_TRANSFORMERS,
            undefined,
            true,
          );
        },
        { tag: NOTE_EDITOR_SYNC_TAG },
      );
      return;
    }
    if (next === acceptedValueRef.current) return;
    acceptedValueRef.current = next;
    onChangeRef.current(next);
  };

  return <OnChangePlugin ignoreSelectionChange onChange={handleChange} />;
}

function SourceNoteEditor(props: {
  readonly label?: string;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly fillAvailableSpace?: boolean;
  readonly editorRef: RefObject<SourceNoteEditorHandle | null>;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onFormatChange?: (formats: SourceNoteFormats) => void;
  readonly onBlur: () => void;
}) {
  const gt = useGT();
  const initialConfig: InitialConfigType = {
    namespace: "ScientSourceNote",
    editorState: () => {
      $convertFromMarkdownString(
        noteMarkdownForEditor(props.value),
        NOTE_MARKDOWN_TRANSFORMERS,
        undefined,
        true,
      );
    },
    onError: (error) => {
      throw error;
    },
    theme: {
      paragraph: "m-0",
      text: { bold: "font-bold", italic: "italic" },
    },
  };

  return (
    <LexicalComposer initialConfig={initialConfig}>
      <div
        className={cn(
          // A visible edge at rest: an empty note reads as a place to type, not as plain text.
          "relative w-full cursor-text rounded-md border border-border px-2 py-1.5 text-start text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-within:bg-accent focus-within:text-accent-foreground",
          props.fillAvailableSpace ? "min-h-0 flex-1" : "h-20",
          props.className,
        )}
        dir="auto"
      >
        <RichTextPlugin
          contentEditable={
            <ContentEditable
              className="h-full w-full overflow-y-auto whitespace-pre-wrap break-words outline-none"
              aria-label={props.label ?? gt`Source note`}
              aria-placeholder={gt`Add a note…`}
              placeholder={<span />}
              onBlur={props.onBlur}
            />
          }
          placeholder={
            <div className="pointer-events-none absolute start-2 top-1.5 text-muted-foreground">
              <T>Add a note…</T>
            </div>
          }
          ErrorBoundary={LexicalErrorBoundary}
        />
        <HistoryPlugin />
        <SourceNoteEditorBridge
          autoFocus={props.autoFocus ?? false}
          editorRef={props.editorRef}
          value={props.value}
          onChange={props.onChange}
          onFormatChange={props.onFormatChange}
        />
      </div>
    </LexicalComposer>
  );
}

function NotePreview(props: {
  readonly value: string;
  readonly onEdit?: () => void;
  readonly editLabel?: string;
}) {
  const gt = useGT();
  const text = (
    <ChatMarkdown
      text={props.value}
      cwd={undefined}
      lineBreaks
      parseRawHtml={false}
      contentDirection="auto"
    />
  );
  if (!props.onEdit) return <div className="px-2 py-1.5 text-start">{text}</div>;
  // The button lies behind the note, not around it: a link in the note stays a link, and a
  // click anywhere else starts editing.
  return (
    <div className="relative rounded-md transition-colors hover:bg-accent focus-within:bg-accent">
      <button
        type="button"
        className="absolute inset-0 cursor-text rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        aria-label={props.editLabel ?? gt`Edit source note`}
        onClick={props.onEdit}
      />
      <div className="pointer-events-none relative px-2 py-1.5 text-start [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
        {text}
      </div>
    </div>
  );
}

function InlineNoteEditor(props: {
  readonly note: ReturnType<typeof useSourceNoteState>;
  readonly label?: string;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(() => props.note.draft.length === 0);
  const editorRef = useRef<SourceNoteEditorHandle>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves editor focus to the end when editing starts
  useEffect(() => {
    if (editing) editorRef.current?.focusAtEnd();
  }, [editing]);

  if (!editing && props.note.draft.trim()) {
    return (
      <NotePreview
        value={props.note.draft}
        onEdit={() => setEditing(true)}
        {...(props.label
          ? {
              editLabel: gt`Edit ${{ toLocaleLowerCase: props.label.toLocaleLowerCase() }}`,
            }
          : {})}
      />
    );
  }
  return (
    <SourceNoteEditor
      {...(props.label ? { label: props.label } : {})}
      editorRef={editorRef}
      value={props.note.draft}
      onChange={props.note.change}
      onBlur={() => {
        void props.note.flush();
        if (props.note.draft.trim()) setEditing(false);
      }}
    />
  );
}

interface QuickNoteResizeSession {
  pointerId: number;
  popup: HTMLElement;
  positioner: HTMLElement | null;
  startX: number;
  startY: number;
  startWidth: number;
  startHeight: number;
  outward: 1 | -1;
  latestX: number;
  latestY: number;
  frameId: number | null;
  previousPositionerTransition: string;
  previousPopupWillChange: string;
}

const QUICK_NOTE_MIN_WIDTH = 288;
const QUICK_NOTE_MIN_HEIGHT = 176;
const QUICK_NOTE_MAX_WIDTH = 512;
const QUICK_NOTE_MAX_HEIGHT = 448;

function resizeQuickNote(popup: HTMLElement, width: number, height: number): void {
  const maxWidth = Math.min(QUICK_NOTE_MAX_WIDTH, window.innerWidth - 24);
  const maxHeight = Math.min(QUICK_NOTE_MAX_HEIGHT, window.innerHeight - 24);
  popup.style.width = `${Math.max(QUICK_NOTE_MIN_WIDTH, Math.min(width, maxWidth))}px`;
  popup.style.height = `${Math.max(QUICK_NOTE_MIN_HEIGHT, Math.min(height, maxHeight))}px`;
}

/** The grip sits on the note's end side: the right one, or the left one in a right-to-left interface. */
function outwardSign(grip: HTMLElement): 1 | -1 {
  return getComputedStyle(grip).direction === "rtl" ? -1 : 1;
}

function applyQuickNoteResize(session: QuickNoteResizeSession): void {
  resizeQuickNote(
    session.popup,
    session.startWidth + session.outward * (session.latestX - session.startX),
    session.startHeight + session.latestY - session.startY,
  );
}

function queueQuickNoteResize(
  session: QuickNoteResizeSession,
  clientX: number,
  clientY: number,
): void {
  session.latestX = clientX;
  session.latestY = clientY;
  if (session.frameId !== null) return;
  session.frameId = window.requestAnimationFrame(() => {
    session.frameId = null;
    applyQuickNoteResize(session);
  });
}

function restoreQuickNoteResizeSession(session: QuickNoteResizeSession): void {
  if (session.frameId !== null) {
    window.cancelAnimationFrame(session.frameId);
    session.frameId = null;
    applyQuickNoteResize(session);
  }
  session.popup.style.willChange = session.previousPopupWillChange;
  if (session.positioner) {
    session.positioner.style.transition = session.previousPositionerTransition;
  }
}

function QuickNoteResizeHandle() {
  const gt = useGT();
  const sessionRef = useRef<QuickNoteResizeSession | null>(null);

  const popupFromTarget = (target: HTMLElement) =>
    target.closest<HTMLElement>('[data-slot="popover-popup"]');
  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    session.latestX = event.clientX;
    session.latestY = event.clientY;
    sessionRef.current = null;
    restoreQuickNoteResizeSession(session);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div
      role="button"
      aria-label={gt`Resize quick note`}
      tabIndex={0}
      className="absolute end-0 bottom-0 z-10 size-8 cursor-nwse-resize rtl:cursor-nesw-resize touch-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onPointerDown={(event) => {
        const popup = popupFromTarget(event.currentTarget);
        if (!popup) return;
        const bounds = popup.getBoundingClientRect();
        const positioner = popup.closest<HTMLElement>('[data-slot="popover-positioner"]');
        sessionRef.current = {
          pointerId: event.pointerId,
          popup,
          positioner,
          startX: event.clientX,
          startY: event.clientY,
          startWidth: bounds.width,
          startHeight: bounds.height,
          outward: outwardSign(event.currentTarget),
          latestX: event.clientX,
          latestY: event.clientY,
          frameId: null,
          previousPositionerTransition: positioner?.style.transition ?? "",
          previousPopupWillChange: popup.style.willChange,
        };
        popup.style.willChange = "width, height";
        if (positioner) positioner.style.transition = "none";
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        const session = sessionRef.current;
        if (!session || session.pointerId !== event.pointerId) return;
        const coalescedEvents = event.nativeEvent.getCoalescedEvents();
        const latestEvent = coalescedEvents[coalescedEvents.length - 1] ?? event.nativeEvent;
        queueQuickNoteResize(session, latestEvent.clientX, latestEvent.clientY);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onKeyDown={(event) => {
        const popup = popupFromTarget(event.currentTarget);
        if (!popup || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
          return;
        }
        const bounds = popup.getBoundingClientRect();
        const step = event.shiftKey ? 32 : 8;
        const outward = outwardSign(event.currentTarget) * step;
        resizeQuickNote(
          popup,
          bounds.width +
            (event.key === "ArrowRight" ? outward : event.key === "ArrowLeft" ? -outward : 0),
          bounds.height + (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0),
        );
        event.preventDefault();
      }}
    >
      <span className="pointer-events-none absolute end-1.5 bottom-2 h-px w-3 -rotate-45 rtl:rotate-45 bg-muted-foreground" />
      <span className="pointer-events-none absolute end-1.5 bottom-1.5 h-px w-2 -rotate-45 rtl:rotate-45 bg-muted-foreground" />
    </div>
  );
}

export function useSourceNoteControls(props: {
  readonly record: ScientSourceDetailResult;
  readonly readOnly?: boolean;
  readonly field?: SourceNoteField;
  readonly storage?: "source" | "pin";
  /** A personal Library names each of a source's two notes; elsewhere the heading is "Notes". */
  readonly heading?: string;
  readonly onSave: SourceNoteSave;
  /** Earlier versions of a project note, restorable from the section. */
  readonly history?: ScientSourceDetailResult["projectNoteHistory"];
}) {
  const gt = useGT();
  const note = useSourceNoteState({ ...props, field: props.field ?? "note" });
  const headingId =
    props.field === "personalNote" ? "source-my-note-heading" : "source-note-heading";
  const heading = props.heading ?? "Notes";
  const quickNoteEditorRef = useRef<SourceNoteEditorHandle>(null);
  const [quickNoteOpen, setQuickNoteOpen] = useState(false);
  const [activeFormats, setActiveFormats] = useState<SourceNoteFormats>(EMPTY_SOURCE_NOTE_FORMATS);

  const handleFormatChange = (formats: SourceNoteFormats) => {
    setActiveFormats((current) =>
      current.bold === formats.bold && current.italic === formats.italic ? current : formats,
    );
  };

  const applyFormat = (format: Extract<TextFormatType, "bold" | "italic">) => {
    quickNoteEditorRef.current?.format(format);
  };

  return {
    button: (
      <Popover open={quickNoteOpen} onOpenChange={setQuickNoteOpen}>
        <PopoverTrigger render={<Button size="xs" variant="ghost" disabled={props.readOnly} />}>
          <StickyNote />
          <T context="noun, a note on a source">Note</T>
        </PopoverTrigger>
        <PopoverPopup
          side="bottom"
          align="end"
          padding="tight"
          className="h-52 w-[min(20rem,calc(100vw-1.5rem))] overflow-hidden"
          style={{ transitionProperty: "scale, opacity" }}
          viewportClassName="min-h-0 overflow-hidden [&>[data-current]]:flex [&>[data-current]]:h-full [&>[data-current]]:min-h-0 [&>[data-current]]:flex-col"
        >
          <div className="flex h-full min-h-0 flex-col gap-2">
            <div className="grid grid-cols-[1fr_auto_1fr] items-center px-1">
              <p className="text-sm font-medium">
                <T>Quick note</T>
              </p>
              <div className="flex items-center gap-px">
                <ScientTooltip content={gt`Bold`}>
                  <Button
                    size="icon-micro"
                    variant={activeFormats.bold ? "selected" : "ghost"}
                    aria-label={gt({ context: "text formatting" })`Bold`}
                    aria-pressed={activeFormats.bold}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => applyFormat("bold")}
                  >
                    <span className="text-xs font-black leading-none" aria-hidden="true">
                      B
                    </span>
                  </Button>
                </ScientTooltip>
                <ScientTooltip content={gt`Italic`}>
                  <Button
                    size="icon-micro"
                    variant={activeFormats.italic ? "selected" : "ghost"}
                    aria-label={gt({ context: "text formatting" })`Italic`}
                    aria-pressed={activeFormats.italic}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => applyFormat("italic")}
                  >
                    <span className="text-xs font-semibold italic leading-none" aria-hidden="true">
                      I
                    </span>
                  </Button>
                </ScientTooltip>
              </div>
              <ScientTooltip content={gt`Close quick note`}>
                <PopoverClose
                  className="justify-self-end"
                  render={
                    <Button size="icon-xs" variant="ghost" aria-label={gt`Close quick note`} />
                  }
                >
                  <X />
                </PopoverClose>
              </ScientTooltip>
            </div>
            <SourceNoteEditor
              autoFocus
              fillAvailableSpace
              editorRef={quickNoteEditorRef}
              value={note.draft}
              onChange={note.change}
              onFormatChange={handleFormatChange}
              onBlur={() => void note.flush()}
            />
            <div className="pe-6 empty:hidden">
              <NoteError error={note.error} />
            </div>
            <QuickNoteResizeHandle />
          </div>
        </PopoverPopup>
      </Popover>
    ),
    section: props.readOnly ? (
      note.draft.trim() ? (
        <section className="space-y-1.5" aria-labelledby={headingId}>
          <h3 id={headingId} className="text-sm font-medium text-foreground">
            {heading}
          </h3>
          <NotePreview value={note.draft} />
        </section>
      ) : null
    ) : (
      <section className="space-y-1.5" aria-labelledby={headingId}>
        <div className="flex items-center justify-between gap-2">
          <h3 id={headingId} className="text-sm font-medium text-foreground">
            {heading}
          </h3>
          {props.history ? (
            <ProjectNoteHistory versions={props.history} onRestore={note.restore} />
          ) : null}
        </div>
        <InlineNoteEditor note={note} {...(props.heading ? { label: props.heading } : {})} />
        <NoteError error={note.error} />
        <NoteConflict note={note} />
      </section>
    ),
  } as const;
}
