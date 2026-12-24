import { translatableError } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react";

/** Refusals from a server busy with other uploads: the upload is sent again. */
const busyRefusals = new WeakSet<object>();

/**
 * Before each resend, a growing delay. The first is short, since the server refuses only while
 * other uploads change its free space as it is measured.
 */
const RETRY_DELAYS_MS = [250, 1_000, 2_000, 4_000, 8_000] as const;

/** Marks `refusal` as one from a server busy with other uploads. */
export function serverBusy<E extends object>(refusal: E): E {
  busyRefusals.add(refusal);
  return refusal;
}

function defaultWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancelled = () => {
      clearTimeout(timer);
      reject(translatableError(msg("Upload cancelled")));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancelled);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancelled, { once: true });
  });
}

/**
 * Sends an upload again while a server busy with other uploads refuses it: up to five times, after
 * a growing delay spread at random, so uploads refused together come back apart. Stops once
 * `signal` aborts; any other failure, or the last refusal, fails the upload.
 */
export async function retryWhileServerBusy<T>(
  send: () => Promise<T>,
  signal: AbortSignal,
  options: {
    readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly random?: () => number;
  } = {},
): Promise<T> {
  const wait = options.wait ?? defaultWait;
  const random = options.random ?? Math.random;
  for (let retry = 0; ; retry++) {
    try {
      return await send();
    } catch (error) {
      const delay = RETRY_DELAYS_MS[retry];
      const busy = typeof error === "object" && error !== null && busyRefusals.has(error);
      if (!busy || delay === undefined || signal.aborted) throw error;
      await wait(delay * (0.5 + random()), signal);
    }
  }
}

/** `send`, sending again while a server busy with other uploads refuses it, until its signal aborts. */
export function retryingWhileServerBusy<I extends { readonly signal: AbortSignal }, T>(
  send: (input: I) => Promise<T>,
): (input: I) => Promise<T> {
  return (input) => retryWhileServerBusy(() => send(input), input.signal);
}
