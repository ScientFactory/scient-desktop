import {
  TERMINAL_COMPUTE_SESSION_STATUSES,
  type ComputeSessionOwner,
  type ComputeSessionRecord,
} from "@t3tools/contracts/scient-compute";

/**
 * What an agent needs to hear when the namespace it last ran code in is gone. Without it the agent
 * finds out from a NameError several calls later, and may not connect the two.
 */
const CONSEQUENCE =
  "Variables, imports and data held in memory are gone; files on disk are unchanged. Re-run your setup code before using names from earlier runs.";

const sameOwner = (left: ComputeSessionOwner | undefined, right: ComputeSessionOwner) =>
  left !== undefined && JSON.stringify(left) === JSON.stringify(right);

/**
 * The session this owner held for the language before `current`, if it ended after its runtime
 * answered. A session that never got that far held nothing to lose, and a fresh one-run lifetime is
 * meant to end.
 */
export function endedPredecessor(
  sessions: ReadonlyArray<ComputeSessionRecord>,
  current: ComputeSessionRecord,
  owner: ComputeSessionOwner,
): ComputeSessionRecord | null {
  let previous: ComputeSessionRecord | null = null;
  for (const session of sessions) {
    if (
      session.sessionId === current.sessionId ||
      session.languageId !== current.languageId ||
      session.lifetime === "fresh" ||
      session.identity === null ||
      !TERMINAL_COMPUTE_SESSION_STATUSES.has(session.status) ||
      !sameOwner(session.owner, owner) ||
      session.createdAt > current.createdAt
    )
      continue;
    if (previous === null || session.createdAt >= previous.createdAt) previous = session;
  }
  return previous;
}

/** How a session ended, as the end of a sentence that names it. */
function endedPhrase(previous: ComputeSessionRecord): string {
  const at = previous.closedAt === null ? "" : ` at ${previous.closedAt}`;
  const reason = previous.lostReason?.trim();
  if (reason !== undefined && reason.length > 0)
    return `ended${at}: ${reason}${/[.!?]$/u.test(reason) ? "" : "."}`;
  return previous.status === "stopped" ? `was stopped${at}.` : `ended${at}.`;
}

/** Said once, on the call that starts the replacement. */
export function replacedSessionNotice(
  previous: ComputeSessionRecord,
  current: ComputeSessionRecord,
): string {
  return `This is a new ${current.languageId} session. Your previous one (${previous.sessionId}) ${endedPhrase(previous)} ${CONSEQUENCE}`;
}

/** Said once, on the first call after the session moved to a new generation. */
export function restartedSessionNotice(current: ComputeSessionRecord): string {
  return `This session (${current.sessionId}) was restarted since your last call. ${CONSEQUENCE}`;
}

export const OWN_SESSION = "this chat's own session, which starts when needed";

/**
 * Why a session an agent named is no longer live, in the words the replacement's notice uses, and
 * the calls that work instead.
 */
export function endedSessionMessage(session: ComputeSessionRecord): string {
  const next = `Read its runs with scient_compute_output. Omit session to run code in ${OWN_SESSION}, or a saved script from a clean start.`;
  const ended = endedPhrase(session);
  return session.lifetime === "fresh"
    ? `Session '${session.sessionId}' ran one file once and ${ended} ${next}`
    : `Session '${session.sessionId}' ${ended} Its variables are gone; files on disk are unchanged. ${next}`;
}
