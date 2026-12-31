import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

const voiceOperationFailedMessage = (m: MessageResolver) =>
  m(msg("Voice operation failed. Try again."));

function sanitizeVoiceErrorMessage(message: string, m: MessageResolver): string {
  const sanitized = message
    .trim()
    .replace(/\n\s*at\s+[\s\S]*$/u, "")
    .replace(
      /^(?:Error invoking remote method '[^']*':\s*|[A-Za-z][A-Za-z0-9_]*Error:\s*|Error:\s*)+/u,
      "",
    )
    .trim();
  return sanitized === "Voice messages must be between 1 ms and 180 seconds."
    ? m(msg("Nothing was recorded. Try again."))
    : sanitized;
}

export function describeVoiceError(error: unknown, m: MessageResolver): string {
  if (error !== null && typeof error === "object" && "safeMessage" in error) {
    const safe = (error as { readonly safeMessage?: unknown }).safeMessage;
    if (typeof safe === "string" && safe.trim().length > 0)
      return sanitizeVoiceErrorMessage(safe, m) || voiceOperationFailedMessage(m);
  }
  if (error instanceof Error) {
    const sanitized = sanitizeVoiceErrorMessage(error.message, m);
    if (sanitized.length > 0) return sanitized;
  }
  return voiceOperationFailedMessage(m);
}

/** The reason a dictation service gave for a failure, when it gave one. */
export function dictationFailureReason(error: unknown): string | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause === null || typeof cause !== "object" || !("reason" in cause)) return undefined;
  return typeof cause.reason === "string" ? cause.reason : undefined;
}

/** What fixes a dictation failure, and so which action its notice offers. */
export type VoiceErrorKind =
  | "no-speech"
  | "sign-in"
  | "settings"
  | "record-again"
  | "microphone"
  | "other";

export function voiceErrorKind(error: unknown): VoiceErrorKind {
  switch (dictationFailureReason(error)) {
    case "signed-out":
      return "sign-in";
    case "update-required":
    case "agent-unavailable":
    case "key-rejected":
    case "consent-required":
    case "model-not-found":
    case "unsupported-language":
      return "settings";
    case "invalid-audio":
      return "record-again";
    default:
      return "other";
  }
}
