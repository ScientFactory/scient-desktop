import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { createThisComputerAtom } from "./thisComputer.ts";

const MAC = EnvironmentId.make("mac");

it("does not say this computer has no environment before that is known", () => {
  const local = Atom.make<EnvironmentId | null>(null).pipe(Atom.keepAlive);
  const lookupPending = Atom.make(true).pipe(Atom.keepAlive);
  const registry = AtomRegistry.make();
  const read = (registersOwnService: boolean) =>
    registry.get(
      createThisComputerAtom({
        localEnvironmentIdAtom: local,
        hostLookupPendingAtom: lookupPending,
        registersOwnService: () => registersOwnService,
      }),
    );

  expect(read(false)).toBeUndefined();
  registry.set(lookupPending, false);
  expect(read(false)).toBeNull();
  // The app's own service registers after the saved computers do.
  expect(read(true)).toBeUndefined();
  registry.set(local, MAC);
  expect(read(true)).toBe(MAC);
});
