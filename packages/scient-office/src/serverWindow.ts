import {
  type AutomationHost,
  type AutomationOperation,
  createServerAutomationHost,
} from "@docx-editor.dev/core/automation";
import type { EditorCollaborationSession } from "@docx-editor.dev/core/collaboration";
import type { CollaborationDocumentPort } from "@docx-editor.dev/core/collaboration/replication";

import type { Change, Entry } from "./ordered/change.ts";
import type { Mode } from "./ordered/suggestions.ts";
import { type Blocked, WordWindow } from "./ordered/window.ts";
import type { WordPackage } from "./word/tree.ts";

const NOTHING = () => () => {};
const OVER =
  "This is part of someone else's suggestion. Accept or reject that first, or comment on it.";

interface Options {
  /** This window, as the room named it. */
  readonly by: string;
  readonly file: Uint8Array;
  readonly opening: WordPackage;
  readonly log: ReadonlyArray<Entry>;
  readonly turn: number;
  /** The one before this of the same name. */
  readonly was: ReturnType<WordWindow["was"]> | undefined;
}

/**
 * A window of the server itself: the engine without a page, for agents and for what was changed
 * outside. It is one of the windows in the room and has to wait for its turn like the others.
 * After an edit that failed it is of no use any more, and another one takes its place.
 */
export class ServerWindow {
  readonly window: WordWindow;
  readonly #host: AutomationHost;
  readonly #sent: Change[] = [];
  #turn: number;
  #seen: number;
  #isBusy = false;
  #mode: Mode = "direct";
  #why: string | null = null;

  constructor({ by, file, opening, log, turn, was }: Options) {
    this.#turn = turn;
    this.#seen = log.length;
    let window: WordWindow | null = null;
    const attach = (port: CollaborationDocumentPort) => {
      window = new WordWindow({
        by,
        opening,
        log,
        port,
        ...(was !== undefined && { was }),
        send: (change) => this.#sent.push(change),
        turn: () => this.#turn,
        mode: () => this.#mode,
        isBusy: () => this.#isBusy,
        onBlocked: (why) => (this.#why ??= reasonOf(why)),
        onOverlap: () => (this.#why ??= OVER),
      });
      return window.destroy;
    };
    const session: EditorCollaborationSession = {
      documentId: "scient-office",
      sessionId: by,
      identity: { actorId: by, name: "Scient", role: "agent" },
      status: () => "ready",
      statusSnapshot: () => ({ status: "ready" }) as never,
      subscribeStatus: NOTHING,
      gateOperations: () => (this.#why === null ? null : "collaboration-session-not-ready"),
      attach,
      get attached() {
        return window !== null;
      },
      flushPendingJournals: () => window?.flush(),
      canUndo: () => false,
      canRedo: () => false,
      undo: () => false,
      redo: () => false,
      setLocalSelection: () => {},
      remoteSelectionMove: () => null,
      participants: () => [],
      subscribeParticipants: NOTHING,
      remoteSelections: () => [],
      subscribeRemoteSelections: NOTHING,
      destroy: () => {},
    };
    const opened = createServerAutomationHost(file, { collaborationModel: { session } });
    if (!opened.ok) throw new Error(`This is not a readable Word file (${opened.reason}).`);
    this.#host = opened.host;
    this.window = window!;
  }

  /** All that was answered so far, and the number of the turn it has now. */
  receive(log: ReadonlyArray<Entry>, turn: number) {
    const news = log.slice(this.#seen);
    this.#seen = log.length;
    this.#turn = turn;
    if (news.length > 0) this.window.receive(news);
  }
  /** The document as it is in the middle of an edit. */
  get pkg(): WordPackage {
    return this.window.shown.pkg;
  }

  /** Makes one change of all that is done in here. Throws when any of it is refused. */
  edit(mode: Mode, work: () => void): ReadonlyArray<Change> {
    this.#mode = mode;
    this.#isBusy = true;
    work();
    this.window.flush();
    this.#isBusy = false;
    this.window.flush();
    return this.#made();
  }
  backTo(state: WordPackage): ReadonlyArray<Change> {
    this.window.backTo(state);
    return this.#made();
  }
  #made() {
    if (this.#why !== null) throw new Error(this.#why);
    return this.#sent.splice(0);
  }

  run(operations: ReadonlyArray<AutomationOperation>): unknown[] {
    const { ok, results } = this.#host.execute({ operations });
    const failed = results.find((result) => result.status === "error");
    // The engine only knows that it was refused.
    if (this.#why !== null) throw new Error(this.#why);
    if (!ok || failed !== undefined)
      throw new Error(failed?.status === "error" ? failed.error.message : "The edit was refused.");
    return results.map((result) => (result.status === "ok" ? result.value : undefined));
  }
  destroy() {
    this.window.destroy();
    this.#host.dispose();
  }
}

const reasonOf = ({ why, fault }: Blocked) =>
  why === undefined
    ? `The edit was refused (${fault instanceof Error ? fault.message : "it failed"}).`
    : `The edit was refused, because ${why}.`;
