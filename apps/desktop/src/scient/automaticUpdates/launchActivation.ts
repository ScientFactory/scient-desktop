// SCIENT-OWNED: what opened Scient, so an install at launch never restarts over it.
import * as Effect from "effect/Effect";

/**
 * Set once the operating system hands this run a file or link (an opened `.scic` file, a prompt or
 * pairing link, a provider sign-in handoff). Those wait in memory for the renderer, so the restart
 * after an install would lose them. Module state, like the opened-file queue, because launch
 * events arrive before the Effect runtime exists.
 */
let externalActivation = false;

export function noteExternalActivation(): void {
  externalActivation = true;
}

/** Whether this run was given a file or link it has not been restarted since. */
export function hasExternalActivation(): boolean {
  return externalActivation;
}

export const externalActivationPending = Effect.sync(hasExternalActivation);

/** Tests only: a fresh run. */
export function resetExternalActivationForTest(): void {
  externalActivation = false;
}
