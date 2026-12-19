import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

const voiceOperationFailedMessage = (m: MessageResolver) =>
  m(msg("Voice operation failed. Try again."));

function sanitizeVoiceErrorMessage(message: string): string {
  const sanitized = message
    .trim()
    .replace(/\n\s*at\s+[\s\S]*$/u, "")
    .replace(
      /^(?:Error invoking remote method '[^']*':\s*|[A-Za-z][A-Za-z0-9_]*Error:\s*|Error:\s*)+/u,
      "",
    )
    .trim();
  return sanitized;
}

export function describeVoiceError(error: unknown, m: MessageResolver): string {
  if (error !== null && typeof error === "object" && "safeMessage" in error) {
    const safe = (error as { readonly safeMessage?: unknown }).safeMessage;
    if (typeof safe === "string" && safe.trim().length > 0)
      return sanitizeVoiceErrorMessage(safe) || voiceOperationFailedMessage(m);
  }
  if (error instanceof Error) {
    const sanitized = sanitizeVoiceErrorMessage(error.message);
    if (sanitized.length > 0) return sanitized;
  }
  return voiceOperationFailedMessage(m);
}
