import {
  ACCOUNTS_PROTOCOL_5,
  type AccountHandoff,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import { codeForPage } from "@t3tools/shared/scientSignInCode";
import * as Redacted from "effect/Redacted";

/** What Android's SMS User Consent gave: the text the person allowed, or why there is none. */
export type TextedCodeRead =
  | { readonly outcome: "read"; readonly text: string }
  | { readonly outcome: "declined" | "timeout" | "stopped" | "unavailable" };

export interface TextedCodeNative {
  readonly read: () => Promise<TextedCodeRead>;
  readonly stop: () => void;
}

/** A code step waiting on one server, as the phone names it across every connected server. */
export interface WaitingCodeStep {
  readonly key: string;
  readonly handoffId: string;
  /** Whether the phone may listen for it unasked: its code comes by text, to a server that takes it. */
  readonly byText: boolean;
}

/** A server from protocol 5 takes a code the phone read; an older one refuses the field. */
export const takesTextedCodes = (data: AccountsSnapshot | null | undefined) =>
  (data?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_5;

export const codeStepKey = (environmentId: string, handoffId: string) =>
  `${environmentId}\n${handoffId}`;

/** Every code step waiting on one server, texted or not: each could be the one a text is for. */
export function waitingCodeSteps(
  environmentId: string,
  data: AccountsSnapshot | null | undefined,
): ReadonlyArray<WaitingCodeStep> {
  const takes = takesTextedCodes(data);
  return (data?.handoffs ?? [])
    .filter((handoff) => handoff.kind === "code")
    .map((handoff) => ({
      key: codeStepKey(environmentId, handoff.handoffId),
      handoffId: handoff.handoffId,
      byText: takes && handoff.via === "text",
    }));
}

/**
 * The code step the phone listens for unasked: the only one waiting on every connected server, and
 * only when its code comes by text. With two, the person picks, so a text never goes to a sign-in
 * that didn't ask for it.
 */
export function soleTextedCodeStep(steps: ReadonlyArray<WaitingCodeStep>) {
  const [first] = steps;
  if (first === undefined || steps.some((step) => step.key !== first.key)) return undefined;
  return first.byText ? first.key : undefined;
}

/**
 * The Insert for a text the person allowed, for the sign-in waiting on its page (`site`): the code
 * the text binds to that page's site, or its one code when it binds none, `ambiguous` when that is
 * the number a code word names among others, for the person to confirm. A code bound to another
 * site or to a payment's frame is `elsewhere`, a text with no single code `none`: nothing is sent.
 */
export function textedCodeInput(handoff: Pick<AccountHandoff, "handoffId" | "site">, text: string) {
  const found = codeForPage(text, handoff.site);
  if ("refused" in found) return found;
  const input = { handoffId: handoff.handoffId, code: Redacted.make(found.code) };
  return found.ambiguous ? { input, ambiguous: true as const } : { input };
}

/** A listener's share of a listen's end: every one sees it end, one acts on a text. */
export type TextedCodeListener = (read: TextedCodeRead, acts: boolean) => void;

/**
 * Android listens for one text at a time: one code step's listens share it, a newer step's replaces
 * it, and a text goes to one listener. Every known server reports its code steps here; while any
 * are unknown, nothing is listened for unasked. `dropped` hears a text read after every listener left.
 */
export function makeTextedCodeReader(native: TextedCodeNative, dropped: () => void = () => {}) {
  let current: { readonly key: string; listeners: Array<TextedCodeListener> } | undefined;
  const reports = new Map<string, ReadonlyArray<WaitingCodeStep> | undefined>();
  const watchers = new Set<() => void>();
  let automatic: string | undefined;
  const recount = () => {
    const known = [...reports.values()];
    const next = known.every(
      (steps): steps is ReadonlyArray<WaitingCodeStep> => steps !== undefined,
    )
      ? soleTextedCodeStep(known.flat())
      : undefined;
    if (next === automatic) return;
    automatic = next;
    for (const watcher of watchers) watcher();
  };
  return {
    /** A server's code steps, or `undefined` while the phone can't see them. */
    report(environmentId: string, steps: ReadonlyArray<WaitingCodeStep> | undefined) {
      reports.set(environmentId, steps);
      recount();
    },
    /** A server the phone no longer knows. */
    forget(environmentId: string) {
      reports.delete(environmentId);
      recount();
    },
    automatic: () => automatic,
    subscribe(watcher: () => void) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    listen(key: string, listener: TextedCodeListener) {
      if (current?.key !== key) {
        if (current !== undefined) native.stop();
        const started: NonNullable<typeof current> = { key, listeners: [] };
        current = started;
        void native
          .read()
          .catch((): TextedCodeRead => ({ outcome: "unavailable" }))
          .then((read) => {
            if (current === started) current = undefined;
            if (read.outcome === "read" && started.listeners.length === 0) return dropped();
            const actor = started.listeners.at(-1);
            for (const each of started.listeners)
              each(read, read.outcome !== "read" || each === actor);
          });
      }
      const listening = current;
      const own: TextedCodeListener = (read, acts) => listener(read, acts);
      listening.listeners.push(own);
      return () => {
        listening.listeners = listening.listeners.filter((each) => each !== own);
        // A card moving on screen leaves and rejoins at once; that keeps the listen and its prompt.
        queueMicrotask(() => {
          if (listening.listeners.length > 0 || current !== listening) return;
          current = undefined;
          native.stop();
        });
      };
    },
  };
}
