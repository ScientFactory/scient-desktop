import {
  applyAgentEdits,
  applySelectionEdit,
  type OfficeAgentEdit,
  type OfficeAgentEditOptions,
  type SelectedText,
} from "./agentEdits.ts";
import type { OfficeActor, OfficeDocument, OfficeEditor } from "./officeDocument.ts";
import { type ParagraphMarks, marksBetween } from "./word/marks.ts";
import { textAndReview, type WordParagraph } from "./word/read.ts";
import { EditRefused } from "./refusal.ts";

/** What came of one command. */
export interface AgentDone {
  /** Its name, to take it back by. Null when there was nothing to change. */
  readonly edit: string | null;
  /** The paragraphs whose text or suggestions it changed, as it left them. */
  readonly changed: ReadonlyArray<WordParagraph>;
  /** Every paragraph it changed in any way, as it left it. */
  readonly made: ParagraphMarks;
  /** The document it was done in, and how much of its log holds it. */
  readonly documentId: string;
  readonly entries: number;
  /** Only the document knows that it was done, and this is what the document says of it. */
  readonly isRepeated?: true;
}
/** One request. Those that ask for the same thing are one command. */
export interface AgentCall {
  /** It was asked before, and is not done again. */
  readonly isRepeated: boolean;
  run(document: OfficeDocument, documentId: string): Promise<AgentDone>;
  /** Nobody waits for this request any more. What no request waits for is not done, if it can. */
  leave(): void;
}

interface Asked {
  readonly start: (document: OfficeDocument, id: string, signal: AbortSignal) => Promise<AgentDone>;
  readonly stop: AbortController;
  /** A named undo or a selection handle can only be used once, even after a read. */
  readonly once: boolean;
  waiting: number;
  doing: Promise<AgentDone> | null;
  done: AgentDone | null;
  /** How often the agent had read when it was done. */
  readAt: number;
}
const MOST_REMEMBERED = 100;

/**
 * What one agent knows of one document, and what it asked for. An answer can get lost, and then the
 * agent asks again: it hears what came of the first time, for as long as it has not read that.
 */
export class AgentDesk {
  readonly #actor: OfficeActor;
  /** The text and pending suggestions of each paragraph as the agent last had it. */
  readonly #seen = new Map<string, string>();
  /** How often the agent has read, and which time it last read each paragraph. */
  #reads = 0;
  readonly #readAt = new Map<string, number>();
  readonly #asked = new Map<string, Asked>();

  constructor(actor: OfficeActor) {
    this.#actor = actor;
  }

  /** The agent gets these paragraphs. `all` are those that are there now. */
  read(paragraphs: ReadonlyArray<WordParagraph>, all: ReadonlyArray<WordParagraph>) {
    this.#reads += 1;
    for (const paragraph of paragraphs) {
      const { id } = paragraph;
      this.#seen.set(id, textAndReview(paragraph));
      this.#readAt.set(id, this.#reads);
    }
    const there = new Map(all.map(({ id }) => [id, this.#readAt.get(id) ?? 0]));
    // That something is gone they know once they have read all the rest.
    const rest = Math.min(this.#reads, ...new Set(there.values()));
    for (const [key, { done, readAt, once, waiting }] of this.#asked) {
      // While a request has no answer yet, the same one can still come again.
      if (done === null || waiting > 0 || once) continue;
      // Now they know, and asking the same again means doing it once more.
      if ([...done.made.keys()].every((id) => (there.get(id) ?? rest) > readAt))
        this.#asked.delete(key);
    }
  }

  /** What they had read when they asked counts, however long it waits for its turn. */
  edit(edits: ReadonlyArray<OfficeAgentEdit>, options: OfficeAgentEditOptions): AgentCall {
    const had = new Map(this.#seen);
    const dependsOn = [...new Set(options.dependsOn)].sort();
    return this.#edit(JSON.stringify([edits, options.suggest === true, dependsOn]), (editor) =>
      applyAgentEdits(editor, edits, { ...options, dependsOn }, had),
    );
  }

  /** Resolve inside the turn. Even a queued retry must never follow a moved selection. */
  replaceSelection(
    handle: string,
    replacement: string,
    resolve: (document: OfficeDocument) => SelectedText,
  ): AgentCall {
    return this.#edit(
      JSON.stringify(["selection", handle, replacement]),
      (editor, document) => applySelectionEdit(editor, resolve(document), replacement),
      true,
    );
  }

  #edit(
    key: string,
    apply: (editor: OfficeEditor, document: OfficeDocument) => Pick<AgentDone, "edit" | "changed">,
    once = false,
  ) {
    return this.#call(
      key,
      (document, documentId, signal) =>
        document.command(
          this.#actor,
          (editor) => {
            const before = document.pkg;
            const result = apply(editor, document);
            return this.#did(document, documentId, before, result);
          },
          signal,
        ),
      once,
    );
  }

  /** Takes back this edit if it can be separated from everything done since. */
  undo(edit: string): AgentCall {
    const undo: Asked["start"] = async (document, documentId, signal) => {
      // From before a restart, or from too long ago for this list.
      const known = document.takenBack(this.#actor, edit);
      if (known !== null) {
        const { before, after, ...rest } = known;
        const made = marksBetween(before, after);
        return { edit: null, made, documentId, ...rest, isRepeated: true };
      }
      const done = await document.undo(this.#actor, signal, edit, (before, changed) =>
        this.#did(document, documentId, before, { edit: null, changed }),
      );
      if (done === null)
        throw new EditRefused(
          "undo",
          "This edit cannot be taken back alone. Check the edit ID and owner, then reread the affected paragraphs before making a correction.",
        );
      // Asked for once more, it is another edit.
      for (const [key, asked] of this.#asked)
        if (asked.done?.edit === edit) this.#asked.delete(key);
      return done;
    };
    return this.#call(`undo ${edit}`, undo, true);
  }

  #did(
    document: OfficeDocument,
    documentId: string,
    before: OfficeDocument["pkg"],
    result: Pick<AgentDone, "edit" | "changed">,
  ): AgentDone {
    for (const paragraph of result.changed) this.#seen.set(paragraph.id, textAndReview(paragraph));
    const made = marksBetween(before, document.pkg);
    return { ...result, made, documentId, entries: document.entries };
  }

  #call(key: string, start: Asked["start"], once = false): AgentCall {
    const known = this.#asked.get(key);
    const asked: Asked = known ?? {
      start,
      stop: new AbortController(),
      once,
      waiting: 0,
      doing: null,
      done: null,
      readAt: 0,
    };
    if (known === undefined) this.#remember(key, asked);
    asked.waiting += 1;
    let isWaiting = true;
    return {
      isRepeated: known !== undefined,
      run: (document, documentId) => (asked.doing ??= this.#do(key, asked, document, documentId)),
      leave: () => {
        if (!isWaiting) return;
        isWaiting = false;
        asked.waiting -= 1;
        if (asked.waiting > 0 || asked.done !== null) return;
        asked.stop.abort();
        this.#forget(key, asked);
      },
    };
  }
  async #do(key: string, asked: Asked, document: OfficeDocument, documentId: string) {
    try {
      const done = await asked.start(document, documentId, asked.stop.signal);
      asked.done = done;
      asked.readAt = this.#reads;
      return done;
    } catch (cause) {
      // Nothing was done, so asking again is asking anew.
      this.#forget(key, asked);
      throw cause;
    }
  }
  #forget(key: string, asked: Asked) {
    if (this.#asked.get(key) === asked) this.#asked.delete(key);
  }
  #remember(key: string, asked: Asked) {
    this.#asked.set(key, asked);
    if (this.#asked.size <= MOST_REMEMBERED) return;
    const oldest = [...this.#asked].find(([, each]) => each.done !== null);
    if (oldest !== undefined) this.#asked.delete(oldest[0]);
  }
}
