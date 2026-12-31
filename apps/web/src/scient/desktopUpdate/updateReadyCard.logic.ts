import type { DesktopUpdateState } from "@t3tools/contracts/ipc";

/** Foreground return after being away at least 1 hour surfaces the inline ready card. */
export const UPDATE_READY_CARD_AWAY_THRESHOLD_MS = 60 * 60 * 1000;
/** Once an update has been ready for 24 hours, the next foreground return surfaces the card. */
export const UPDATE_READY_CARD_READY_AGE_THRESHOLD_MS = 24 * 60 * 60 * 1000;
/** Dismissing the card hides it for 24 hours across all windows and restarts. */
export const UPDATE_READY_CARD_DISMISS_DURATION_MS = 24 * 60 * 60 * 1000;

export interface UpdateReadyCardEligibilityInput {
  readonly state: DesktopUpdateState | null;
  readonly managedDenial: string | undefined;
  readonly dismissedUntil: number | null;
  readonly now: number;
}

export interface UpdateReadyCardReturnInput extends UpdateReadyCardEligibilityInput {
  /** How long Scient was away/unfocused/hidden/asleep before returning to foreground. */
  readonly awayMs: number;
  /** Epoch ms when the current downloadedVersion first became ready. */
  readonly readySince: number | null;
  /** True when local agent turns, queued runs, Compute work, or active user editing should not be interrupted. */
  readonly activeWorkBlocking: boolean;
}

/**
 * Whether the update state itself allows showing the inline sidebar ready card.
 * Preserves manual Retry, policy disable/channel blocks, track mismatch, and not-applied guards.
 */
export function isUpdateReadyCardEligible(input: UpdateReadyCardEligibilityInput): boolean {
  const { state, managedDenial, dismissedUntil, now } = input;
  if (managedDenial !== undefined) return false;
  if (state === null || !state.enabled) return false;
  if (state.status !== "downloaded") return false;
  if (state.errorContext !== null) return false;
  if (state.channelBlockedByPolicy === true || state.trackMismatch !== undefined) return false;
  const version = state.downloadedVersion;
  if (version === null || version.trim().length === 0) return false;
  if (version === state.currentVersion) return false;
  if (state.notAppliedVersion !== undefined && version === state.notAppliedVersion) return false;
  const effectiveDismissedUntil = Math.max(dismissedUntil ?? 0, state.readyCardDismissedUntil ?? 0);
  if (effectiveDismissedUntil > 0 && now < effectiveDismissedUntil) return false;
  return true;
}

/**
 * Reveals the inline sidebar ready card on foreground return after >=1h away,
 * or on the next foreground return once ready >=24h, unless work is active.
 */
export function shouldRevealUpdateReadyCardOnReturn(input: UpdateReadyCardReturnInput): boolean {
  if (!isUpdateReadyCardEligible(input)) return false;
  if (input.activeWorkBlocking) return false;
  if (input.awayMs >= UPDATE_READY_CARD_AWAY_THRESHOLD_MS) return true;
  const readySince = input.readySince ?? input.state?.readySince ?? null;
  if (
    readySince !== null &&
    Number.isFinite(readySince) &&
    input.awayMs > 0 &&
    input.now - readySince >= UPDATE_READY_CARD_READY_AGE_THRESHOLD_MS
  ) {
    return true;
  }
  return false;
}

/**
 * Whether an element currently holding focus indicates active text entry or terminal work
 * that should not be interrupted by popping a new layout card.
 */
export function isActiveEditingElement(element: Element | null): boolean {
  if (element === null || !(element instanceof HTMLElement)) return false;
  const tag = element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (element.isContentEditable) return true;
  if (
    element.closest('[data-composer-rich-text="true"]') !== null ||
    element.closest(".xterm") !== null ||
    element.closest('[role="dialog"]') !== null
  ) {
    return true;
  }
  return false;
}
