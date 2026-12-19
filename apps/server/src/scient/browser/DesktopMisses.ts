/**
 * How long an agent's new tabs in a thread skip waiting for the desktop app once it left them
 * unclaimed, unless it takes a tab of that thread first. Then one tab waits again.
 */
export const DESKTOP_MISS_RETRY_MS = 2 * 60_000;

/**
 * Misses in a row, with no tab of the thread taken between them, before the next agent tabs stop
 * waiting. One can be a slow page or a window opening; two mean no window renders the thread.
 */
const MISSES_TO_SKIP = 2;

/**
 * The threads whose agent tabs the desktop app did not take. The desktop takes a tab only while a
 * Scient window there renders the thread; until it shows it does, every further agent tab would
 * spend the whole attach wait before falling back to the headless browser.
 */
export class DesktopMisses {
  private readonly misses = new Map<string, { count: number; at: number }>();
  private readonly retryAfterMs: number;
  private readonly now: () => number;

  constructor(retryAfterMs = DESKTOP_MISS_RETRY_MS, now: () => number = () => performance.now()) {
    this.retryAfterMs = retryAfterMs;
    this.now = now;
  }

  /** Whether a new agent tab in this thread should wait for the desktop to take it. */
  shouldWait(threadId: string) {
    const missed = this.misses.get(threadId);
    if (missed === undefined || missed.count < MISSES_TO_SKIP) return true;
    if (this.now() - missed.at < this.retryAfterMs) return false;
    // One tab looks again; another miss skips at once.
    missed.count = MISSES_TO_SKIP - 1;
    return true;
  }

  missed(threadId: string) {
    const count = (this.misses.get(threadId)?.count ?? 0) + 1;
    this.misses.set(threadId, { count, at: this.now() });
  }

  /** The desktop took a tab of this thread: it renders the thread. */
  attached(threadId: string) {
    this.misses.delete(threadId);
  }
}
