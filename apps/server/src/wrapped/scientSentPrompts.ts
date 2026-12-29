/** What tells a prompt sent here from a copy or an import, using T3’s prompt opening. */
export interface StoredPrompt {
  readonly sentAt: string;
  readonly opening: string | null;
  readonly textLength: number | null;
  readonly threadCreatedAt: string;
  /** 1 when the prompt came in with an import: it was typed in another app or by someone else. */
  readonly imported: number;
}

/**
 * The prompts sent in Scient on this computer, each once. A fork stores a copy of its parent's
 * prompts, with the instant they were sent. Each prompt stays in the oldest thread that has it,
 * and goes if that thread imported it, so a fork's copy of imported history goes too.
 */
export function promptsSentHere<Row extends StoredPrompt>(
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> {
  const sent = new Map<string, Row>();
  for (const row of rows) {
    const key = `${row.sentAt}\0${row.textLength}\0${row.opening?.codePointAt(0) ?? row.opening}`;
    const kept = sent.get(key);
    if (kept === undefined || row.threadCreatedAt < kept.threadCreatedAt) sent.set(key, row);
  }
  return Array.from(sent.values()).filter((row) => row.imported !== 1);
}
