import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { WhatsAppError } from "@t3tools/contracts/scient/whatsapp";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

const isWhatsAppError = Schema.is(WhatsAppError);
const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

/** What a failed WhatsApp command tells the user, or null for success and interruption. */
export function whatsAppFailureMessage(
  result: AtomCommandResult<unknown, unknown>,
  m: MessageResolver,
): string | null {
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  if (isWhatsAppError(error)) return error.message;
  if (isAuthorizationError(error))
    return m(msg("This connection is not allowed to change WhatsApp."));
  return m(msg("Scient could not complete this request. Try again."));
}
