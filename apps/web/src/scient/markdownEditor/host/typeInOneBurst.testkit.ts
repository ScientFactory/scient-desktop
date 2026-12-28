import { expect, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";

/**
 * Keep the history clock fixed until the document receives every key so that
 * one undo removes the whole burst even on a slow machine.
 */
export async function typeInOneBurst(
  lease: MarkdownPersistenceLease,
  keys: string,
  expected: string,
) {
  using _now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  await userEvent.keyboard(keys);
  await expect.poll(() => lease.getSnapshot().draftSource).toBe(expected);
}
