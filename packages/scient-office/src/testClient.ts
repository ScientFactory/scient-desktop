import {
  createCollaborationDocumentPort,
  type CollaborationDocumentPort,
} from "@docx-editor.dev/core/collaboration/replication";
import { TreePackageStore } from "@docx-editor.dev/core/store";

import {
  type OpenedWord,
  WordClient,
  type WordClientOptions,
  type WordKept,
  type WordShelf,
} from "./word/client.ts";
import { openWord } from "./word/open.ts";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** What the windows of one browser leave for each other. */
export class TestShelf implements WordShelf {
  readonly open = new Set<string>();
  isFull = false;
  readonly kept = new Map<string, WordKept>();
  hold = (window: string) => {
    this.open.add(window);
    return () => void this.open.delete(window);
  };
  keep = (window: string, kept: WordKept | null) => {
    if (kept === null) this.kept.delete(window);
    else if (this.isFull) return false;
    else this.kept.set(window, copy(kept));
    return true;
  };
  left = async () =>
    [...this.kept]
      .filter(([window]) => !this.open.has(window))
      .map(([window, kept]) => ({ window, kept: copy(kept), letGo: this.hold(window) }));
}

/** An editor without a page, on the client that Scient's editor uses. */
export class TestClient {
  readonly client: WordClient;
  readonly #off: () => void;
  #opened: OpenedWord | null = null;
  #store: TreePackageStore | null = null;
  #port: CollaborationDocumentPort | null = null;
  #detach = () => {};
  /** What waited too long for the turn, and went beside the paragraph. */
  readonly late: string[] = [];

  constructor(
    options: Pick<WordClientOptions, "send" | "again">,
    shelf = new TestShelf(),
    /** Its editor comes only with `mount`. */
    isSlow = false,
  ) {
    this.client = new WordClient({ color: "#2563eb", shelf, ...options });
    this.#off = isSlow ? () => {} : this.client.subscribe(() => this.mount());
  }
  /** What React does when there is another document. */
  mount() {
    const { opened } = this.client.view();
    if (opened === null || opened === this.#opened) return;
    this.#detach();
    this.#opened = opened;
    const pkg = openWord(opened.file);
    this.#store = new TreePackageStore(pkg, pkg.parts.get(pkg.mainDocumentPart)!);
    this.#port = createCollaborationDocumentPort(this.#store, { documentId: "d" });
    this.#detach = opened.session.attach(this.#port);
  }
  get texts() {
    return this.#port?.paragraphs().map(({ text }) => text) ?? [];
  }
  get view() {
    return this.client.view();
  }
  get drafts() {
    return this.client.view().drafts.map(({ text }) => text);
  }
  /** Types once it is their turn, if that comes in time. */
  type(at: number, text: string, offset = 0) {
    this.#edit(at, { op: "insertText", text, offset });
  }
  erase(at: number, start: number, end: number) {
    this.#edit(at, { op: "deleteText", start, end });
  }
  bold(at: number) {
    this.#edit(at, { op: "setRunProperties", start: 0, end: 1, properties: [{ localName: "b" }] });
  }
  #edit(at: number, op: { readonly op: string; readonly [key: string]: unknown }) {
    const { session } = this.#opened!;
    const { nodeId: paragraphId } = this.#port!.paragraphs()[at]!;
    const run = () => {
      this.#store!.transact(
        { kind: "body" },
        (context) => context.apply({ ...op, paragraphId } as never),
        { actorId: session.identity.actorId },
      );
      session.flushPendingJournals();
    };
    // They write it again in the next pause.
    const beside = () => {
      this.late.push(String(op["text"]));
      session.turn.do({ patient: true, run });
    };
    session.turn.do({ run, beside });
  }
  close() {
    this.client.close();
    this.#off();
  }
}
