import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { isHostedStaticApp } from "../../hostedPairing.ts";
import { isLocalEnvironmentDisabled } from "../../localEnvironment.ts";
import {
  hostEnvironmentLookupPendingAtom,
  localEnvironmentIdAtom,
} from "../../state/primaryEnvironment.ts";

export function createThisComputerAtom(input: {
  readonly localEnvironmentIdAtom: Atom.Atom<EnvironmentId | null>;
  readonly hostLookupPendingAtom: Atom.Atom<boolean>;
  /** Whether the app registers this computer's own service, which happens after saved computers. */
  readonly registersOwnService: () => boolean;
}) {
  return Atom.make((get): EnvironmentId | null | undefined => {
    const id = get(input.localEnvironmentIdAtom);
    if (id !== null) return id;
    return input.registersOwnService() || get(input.hostLookupPendingAtom) ? undefined : null;
  }).pipe(Atom.withLabel("web-this-computer"));
}

/** This computer's environment: null when it has none, undefined while that is not known yet. */
export const thisComputerAtom = createThisComputerAtom({
  localEnvironmentIdAtom,
  hostLookupPendingAtom: hostEnvironmentLookupPendingAtom,
  registersOwnService: () => !isHostedStaticApp() && !isLocalEnvironmentDisabled(),
});
