import { ACCOUNTS_PROTOCOL_5, type AccountsSnapshot } from "@t3tools/contracts";
import { codeInText } from "@t3tools/shared/scientSignInCode";
import * as Redacted from "effect/Redacted";

/** What Android's SMS User Consent gave: the text the person allowed, or why there is none. */
export type TextedCodeRead =
  | { readonly outcome: "read"; readonly text: string }
  | { readonly outcome: "declined" | "timeout" | "stopped" | "unavailable" };

export interface TextedCodeNative {
  readonly read: () => Promise<TextedCodeRead>;
  readonly stop: () => void;
}

/** A server from protocol 5 takes a code the phone read; an older one refuses the field. */
export const takesTextedCodes = (data: AccountsSnapshot | null | undefined) =>
  (data?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_5;

/**
 * The sign-in the phone listens for unasked: the only code step waiting on the server. With two,
 * the person picks, so a text never goes to a sign-in that didn't ask for it.
 */
export function soleCodeHandoff(data: AccountsSnapshot | null | undefined) {
  if (!takesTextedCodes(data)) return undefined;
  const waiting = data?.handoffs?.filter((handoff) => handoff.kind === "code") ?? [];
  return waiting.length === 1 ? waiting[0]!.handoffId : undefined;
}

/** The Insert for a text the person allowed: its one code, or none when it holds no single code. */
export function textedCodeInput(handoffId: string, text: string) {
  const code = codeInText(text);
  return code === undefined ? undefined : { handoffId, code: Redacted.make(code) };
}

/**
 * Android listens for one text at a time. Listens for one sign-in share it, the newest sign-in
 * replaces an older one's, and the text goes to one listener so it is inserted once.
 */
export function makeTextedCodeReader(native: TextedCodeNative) {
  let current:
    | { readonly handoffId: string; deliver: Array<(read: TextedCodeRead) => void> }
    | undefined;
  return {
    listen(handoffId: string, deliver: (read: TextedCodeRead) => void) {
      if (current?.handoffId !== handoffId) {
        if (current !== undefined) native.stop();
        const started: NonNullable<typeof current> = { handoffId, deliver: [] };
        current = started;
        void native
          .read()
          .catch((): TextedCodeRead => ({ outcome: "unavailable" }))
          .then((read) => {
            if (current === started) current = undefined;
            started.deliver.at(-1)?.(read);
          });
      }
      const listening = current;
      const own = (read: TextedCodeRead) => deliver(read);
      listening.deliver.push(own);
      return () => {
        listening.deliver = listening.deliver.filter((each) => each !== own);
        if (listening.deliver.length > 0 || current !== listening) return;
        current = undefined;
        native.stop();
      };
    },
  };
}
