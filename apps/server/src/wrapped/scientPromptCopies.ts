/** What identifies one stored copy of a prompt, without its text. */
export interface StoredPrompt {
  readonly sentAt: string;
  readonly firstCharacter: string | null;
  readonly textLength: number | null;
  readonly threadCreatedAt: string;
}

/**
 * A fork keeps a copy of the conversation it was made from, so a prompt sent once can be
 * stored in several threads. Each is counted once, in the thread that has existed longest.
 * Copies keep the instant they were sent, to the millisecond.
 */
export function withoutPromptCopies<Row extends StoredPrompt>(
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> {
  const sent = new Map<string, Row>();
  for (const row of rows) {
    const key = `${row.sentAt}\0${row.textLength}\0${row.firstCharacter}`;
    const kept = sent.get(key);
    if (kept === undefined || row.threadCreatedAt < kept.threadCreatedAt) sent.set(key, row);
  }
  return Array.from(sent.values());
}
