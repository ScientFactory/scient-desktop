import type {
  CanonicalBinaryDescriptor,
  CanonicalNodeDescriptor,
  CanonicalPrimitiveEffect,
} from "@docx-editor.dev/core/collaboration/replication";

/** The engine's own effect, with its places said by neighbours instead of by numbers. */
export type Effect =
  | Exclude<
      CanonicalPrimitiveEffect,
      { readonly kind: "spliceChildren" | "moveNode" | "putNode" | "putBinary" }
    >
  /** `turn`: the node stays, and only becomes another kind. */
  | { readonly kind: "putNode"; readonly descriptor: CanonicalNodeDescriptor; readonly turn?: true }
  | {
      readonly kind: "splice";
      readonly parent: string;
      /** The sibling before the place, or null for the first place. */
      readonly after: string | null;
      readonly gone: ReadonlyArray<string>;
      readonly put: ReadonlyArray<string>;
    }
  | {
      readonly kind: "putBinary";
      readonly descriptor: CanonicalBinaryDescriptor;
      /** Base64. */
      readonly bytes: string;
    };

/**
 * One edit. It goes in only from the window that has the turn, and only on the very document it
 * was made on.
 */
export interface Change {
  readonly id: string;
  readonly by: string;
  /** The turn it was made in. */
  readonly turn: number;
  /** The last change in the document it was made on, maybe one the server has not answered yet. */
  readonly seen: string;
  readonly effects: ReadonlyArray<Effect>;
  /** It takes a step back, or makes one again. */
  readonly back?: true;
  /** The agent edit taken back when it was not the last step. */
  readonly undoOf?: string;
}

/** The server's last word on a change that did not go in. It is kept in the list like the others. */
export interface Refused {
  readonly refused: string;
  readonly why: string;
}
/** The server gave a window its name, and with it numbers nobody else may use. */
export interface Opened {
  readonly opened: string;
  /** What it does belongs to whoever is writing, who can take it back. */
  readonly agent?: true;
}
export type Entry = Change | Refused | Opened;
export const isChange = (entry: Entry): entry is Change => "effects" in entry;
export const isRefused = (entry: Entry): entry is Refused => "refused" in entry;

/** The document as the file was opened, before any change. */
export const OPENING = "";

/** The version a read, a rendered page and a selection share. Opening a window or
 * refusing an edit advances the log cursor, but leaves this version unchanged. */
export const wordVersion = (documentId: string, lastChange: string) =>
  `${documentId}:${lastChange || "0"}`;

// oxlint-disable-next-line effecttsgo/extends-native-error -- plain code, caught in the tree.
export class NotApplicable extends Error {
  readonly kind: RefusalKind;
  constructor(why: string, kind: RefusalKind = "would-damage") {
    super(why);
    this.kind = kind;
  }
}
/** What stood in the way of an edit, as one closed word. Usage reports count these. */
export type RefusalKind = "would-damage" | "other-suggestion" | "waiting";
export const refuse = (why: string, kind?: RefusalKind): never => {
  throw new NotApplicable(why, kind);
};

/** Bytes as they go over the wire. */
export const base64Of = (bytes: Uint8Array) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};
