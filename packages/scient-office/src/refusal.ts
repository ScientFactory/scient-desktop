/** Why the document did not do what was asked, as one closed word. Usage reports count these. */
export type RefusalReason =
  | "stale"
  | "not-there"
  | "quote-missing"
  | "quote-ambiguous"
  | "quote-cut"
  | "read-only-part"
  | "pending-suggestion"
  | "citation-or-field"
  | "linked-content"
  | "bookmark"
  | "table"
  | "style"
  | "overlap"
  | "characters"
  | "invalid"
  | "selection"
  | "busy"
  | "undo"
  | "would-damage";

/** An edit that was not made. The message is for whoever asked, the reason for counting. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- plain code, caught by the store.
export class EditRefused extends Error {
  readonly reason: RefusalReason;
  constructor(reason: RefusalReason, message: string) {
    super(message);
    this.reason = reason;
  }
}
