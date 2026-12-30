/** What the Word editor tells the shared recorder (`../office/officeAnalytics`), in its closed names. */
import type { OfficeAction, OfficeReason } from "@scientfactory/analytics/office";
import type { Acted, Blocked, WordView } from "@scientfactory/scient-office/session";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { type OfficeConsent, OfficeEditing } from "../office/officeAnalytics";
import { safely } from "../office/safely";

/** Commands that only change what is on the screen. */
const VIEWS =
  /^(?:toggleReviewPane|open\w*|toggle(?:ParagraphMarks|Bookmarks)|navigate\w*|setReviewDisplayMode|setEditingMode|selectTableRegion|goToBookmark|copyFormatting|(?:edit|exit)HeaderFooter)$/u;
const MARKS: Readonly<Record<string, OfficeAction>> = {
  bold: "bold",
  italic: "italic",
  underline: "underline",
  strike: "strike",
  superscript: "script",
  subscript: "script",
  fontFamily: "font",
  fontSize: "font-size",
  color: "text-color",
  highlight: "highlight",
  hyperlink: "link",
  link: "link",
};
/** The engine's commands, by the names reports use. The first that fits. */
const ACTIONS: ReadonlyArray<readonly [RegExp, OfficeAction]> = [
  [/^undo$/u, "undo"],
  [/^redo$/u, "redo"],
  [/^copy$/u, "copy"],
  [/^cut$/u, "cut"],
  [/^paste$/u, "paste"],
  [/^pasteWithoutFormatting$/u, "paste-plain"],
  [/^pasteFormatting$/u, "format-painter"],
  [/^replaceMatch$/u, "replace"],
  [/^replaceAllMatches$/u, "replace-all"],
  [/^(?:in|de)creaseFontSize$/u, "font-size"],
  [/^clearFormatting$/u, "clear-format"],
  [/^setAlignment$/u, "align"],
  [/^setParagraphDirection$/u, "text-direction"],
  [/^setLineSpacing$/u, "line-spacing"],
  [/^(?:set|adjust)Indent$/u, "indent"],
  [/^(?:toggleList|(?:restart|continue)ListNumbering)$/u, "list"],
  [/^(?:apply|set)(?:Paragraph)?Style$/u, "style"],
  [/^setParagraph\w+$/u, "paragraph"],
  [/^insertRow$/u, "row-insert"],
  [/^deleteRow$/u, "row-delete"],
  [/^insertColumn$/u, "column-insert"],
  [/^deleteColumn$/u, "column-delete"],
  [/^mergeCells$/u, "cells-merge"],
  [/^splitCell$/u, "cells-split"],
  [/^setCellFill$|^setTableCell/u, "cell-style"],
  [/^insertTable$/u, "table-insert"],
  [/^deleteTable$/u, "table-delete"],
  [/Table|HeaderRow|^move(?:Row|Column)$|^deleteCells$/u, "table-change"],
  [/^insertImage$/u, "image-insert"],
  [/Image|^setWatermark$/u, "image-change"],
  [/Chart/u, "chart"],
  [/^setShape/u, "shape"],
  [/^insertTextBox$/u, "text-box"],
  [/^addComment$/u, "comment"],
  [/^(?:replyToReviewItem|replyComment)$/u, "comment-reply"],
  [/^setCommentText$/u, "comment-edit"],
  [/^(?:setCommentResolved|resolveComment)$/u, "comment-resolve"],
  [/^(?:deleteReviewItem|deleteComment)$/u, "comment-delete"],
  [/^accept(?:ReviewItem|Revision)$/u, "tracked-accept"],
  [/^reject(?:ReviewItem|Revision)$/u, "tracked-reject"],
  [/AllRevisions$|^resolveAllReviewChanges$/u, "tracked-decide-all"],
  [/Notes?(?:Properties)?$/u, "note"],
  [/HeaderFooter/u, "header-footer"],
  [/Toc$/u, "contents-table"],
  [/Bookmark$/u, "bookmark"],
  [/^setPage/u, "page-setup"],
  [/Break(?:Type)?$/u, "break"],
  [/Fields?$/u, "field"],
  [/ContentControl/u, "content-control"],
  [/Equation/u, "equation"],
  [/[Ll]ink/u, "link"],
];
/** Undefined for a command that is no action of theirs on the document. */
export function wordAction({ type, mark }: Pick<Acted, "type" | "mark">): OfficeAction | undefined {
  if (VIEWS.test(type)) return undefined;
  if (mark !== undefined) return MARKS[mark] ?? "other";
  return ACTIONS.find(([name]) => name.test(type))?.[1] ?? "other";
}

/** The editor's own shortcuts, with Command or Control. */
const SHORTCUTS: Readonly<Record<string, OfficeAction>> = {
  b: "bold",
  i: "italic",
  u: "underline",
  k: "link",
  m: "indent",
  y: "redo",
  l: "align",
  e: "align",
  r: "align",
  j: "align",
  1: "line-spacing",
  2: "line-spacing",
  5: "line-spacing",
  ">": "font-size",
  "<": "font-size",
};
/** What a change right after this event would be. The key itself is not kept. */
function inputAction(event: Event): OfficeAction | undefined {
  if (event.type === "paste") return "paste";
  if (event.type === "cut") return "cut";
  if (event.type === "drop") return "drag";
  if (event instanceof InputEvent)
    return /^(?:insert|delete)(?!From|ByCut|ByDrag)/u.test(event.inputType) ? "type" : undefined;
  if (!(event instanceof KeyboardEvent)) return undefined;
  const key = event.key.toLowerCase();
  if (!event.metaKey && !event.ctrlKey)
    return key.length === 1 || ["enter", "backspace", "delete", "tab"].includes(key)
      ? "type"
      : undefined;
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  if (["c", "x", "v", "meta", "control", "shift", "alt"].includes(key)) return undefined;
  return ["backspace", "delete"].includes(key) ? "type" : (SHORTCUTS[key] ?? "other");
}

const CODES: Readonly<Record<string, OfficeReason>> = {
  notFound: "not-found",
  ambiguous: "not-found",
  outOfBounds: "not-found",
  locked: "locked",
  bound: "locked",
  typeMismatch: "unsupported",
  kindMismatch: "unsupported",
  unsupported: "unsupported",
  invalidArgs: "invalid",
};
const blockedReason = ({ isStale, kind, fault }: Blocked): OfficeReason =>
  fault !== undefined ? "engine" : isStale === true ? "stale" : (kind ?? "unsupported");

const OPEN_REASONS: ReadonlyArray<OfficeReason> = ["unavailable", "unreadable", "disconnected"];
const SAVE_REASONS: ReadonlyArray<OfficeReason> = [
  "unavailable",
  "unreadable",
  "moved",
  "changed",
  "read-only",
  "not-written",
  "check-failed",
];
const listed = (reasons: ReadonlyArray<OfficeReason>, code: string | undefined): OfficeReason =>
  reasons.find((reason) => reason === code) ?? "other";

/** Follows one open Word file, from the request to open it until its editor is gone. */
export class WordAnalytics {
  readonly #editing: OfficeEditing;
  #before: WordView | undefined;
  /** An edit made here is not in the file yet, as far as this editor knows. */
  #isUnsaved = false;
  /** An edit that was refused just now, until it is known which command that was. */
  #blocked: OfficeReason | undefined;
  /** What a key, the clipboard or the mouse is about to do. */
  #input: OfficeAction | undefined;
  /** What just changed the document, until it is known whether a command did. */
  #edited: OfficeAction | undefined;

  constructor(environmentId: EnvironmentId, cwd: string, path: string, consent?: OfficeConsent) {
    this.#editing = new OfficeEditing("word", environmentId, cwd, path, consent);
    this.#editing.open();
  }

  /** The pages are there and take what is typed. Returns how to stop listening to them. */
  ready(file: Uint8Array, root: Element): () => void {
    this.#editing.ready(file);
    // What was wrong already is said once, now that there is a session.
    const view = this.#before;
    this.#before = undefined;
    if (view !== undefined) this.see(view);
    const stop = this.#editing.watch(root);
    const input = (event: Event) =>
      safely(() => {
        this.#input = inputAction(event) ?? this.#input;
      });
    const forget = () => {
      this.#input = undefined;
    };
    const listening = { capture: true, passive: true } as const;
    const kinds = ["keydown", "beforeinput", "paste", "cut", "drop"];
    root.addEventListener("pointerdown", forget, listening);
    for (const kind of kinds) root.addEventListener(kind, input, listening);
    return () => {
      stop();
      root.removeEventListener("pointerdown", forget, listening);
      for (const kind of kinds) root.removeEventListener(kind, input, listening);
    };
  }

  onAct = (acted: Acted) =>
    safely(() => {
      const action = wordAction(acted);
      // The change it made came first, and was not typed.
      this.#edited = undefined;
      this.#input = undefined;
      const blocked = this.#blocked;
      this.#blocked = undefined;
      if (action === undefined) return;
      // The engine can say yes to what was then taken back.
      if (acted.isDone && blocked === undefined) return this.#editing.did(action);
      const reason = blocked ?? CODES[acted.code ?? ""] ?? "unsupported";
      this.#editing.problem({
        step: "edit",
        result: "refused",
        reason,
        action,
        shown: blocked !== undefined,
      });
    });
  /** Keys, the clipboard and the mouse change the document without a command. */
  onEdit = () => {
    this.#isUnsaved = true;
    const action = this.#input;
    if (action === undefined) return;
    if (action !== "type") this.#input = undefined;
    this.#edited = action;
    queueMicrotask(() => {
      if (this.#edited === undefined) return;
      this.#edited = undefined;
      this.#editing.did(action);
    });
  };
  onBlocked = (why: Blocked) => {
    const reason = blockedReason(why);
    this.#blocked = reason;
    // A command that was refused says so itself, right after this. Typing does not.
    queueMicrotask(() => {
      if (this.#blocked !== reason) return;
      this.#blocked = undefined;
      const action = this.#input;
      this.#editing.problem({ step: "edit", result: "refused", reason, action, shown: true });
    });
  };

  /** What the document and its file have come to. */
  see(view: WordView) {
    safely(() => this.#see(view));
  }
  #see(view: WordView) {
    const before = this.#before;
    this.#before = view;
    if (view.opened === null) {
      if (view.problem !== null && view.problem !== before?.problem)
        this.#editing.failed(listed(OPEN_REASONS, view.problemCode));
      return;
    }
    const session = this.#editing;
    // `ready` looks at it again.
    if (!session.isReady) return;
    if (!view.isKept && before?.isKept !== false)
      session.problem({ step: "draft", result: "failed", reason: "storage-full", shown: true });
    if (view.isKept && before?.isKept === false) session.worked("draft");
    if (view.hasUnread && !before?.hasUnread)
      session.problem({ step: "draft", result: "failed", reason: "draft-unreadable", shown: true });
    const [status, had] = [view.status, before?.status];
    if (status === null || status === had) return;
    if (status.notAdded > (had?.notAdded ?? 0))
      session.problem({ step: "merge", result: "failed", reason: "changed", shown: true });
    const { problem } = status;
    if (problem === "draft-unreadable" && had?.problem !== problem)
      session.problem({ step: "draft", result: "failed", reason: problem, shown: true });
    // Everyone who has the document open hears of each save. It is theirs if they had edited, and
    // not if an agent or another window did.
    if (!this.#isUnsaved) return;
    if (status.saved) {
      if (had?.saved === false) session.worked("save", status.saveMs);
      this.#isUnsaved = had?.saved !== false;
    } else if (problem !== undefined && problem !== "draft-unreadable" && had?.problem !== problem)
      session.problem({
        step: "save",
        result: "failed",
        reason: listed(SAVE_REASONS, problem),
        shown: true,
      });
  }

  show(isShown: boolean) {
    this.#editing.show(isShown);
  }
  /** They asked for the reader. */
  toReader() {
    this.#editing.toReader();
  }
  save() {
    this.#editing.did("save");
  }
  close() {
    this.#editing.close();
  }
}
