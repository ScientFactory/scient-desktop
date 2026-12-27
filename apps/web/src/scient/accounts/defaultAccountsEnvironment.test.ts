import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { createDefaultAccountsEnvironmentIdAtom } from "./defaultAccountsEnvironment";

const LOCAL = EnvironmentId.make("local");
const OFFLINE = EnvironmentId.make("offline");
const FIRST = EnvironmentId.make("first");
const SECOND = EnvironmentId.make("second");

it.each([
  { name: "this computer", local: LOCAL, connected: [FIRST, LOCAL], expected: LOCAL },
  {
    name: "the first connected computer in catalog order",
    local: null,
    connected: [SECOND, FIRST],
    expected: FIRST,
  },
  { name: "nothing while no computer is connected", local: null, connected: [], expected: null },
])("opens Accounts on $name", ({ local, connected, expected }) => {
  const atom = createDefaultAccountsEnvironmentIdAtom({
    localEnvironmentIdAtom: Atom.make<EnvironmentId | null>(local),
    connectedEnvironmentIdsAtom: Atom.make<ReadonlyArray<EnvironmentId>>(connected),
    catalogValueAtom: Atom.make({
      entries: new Map([OFFLINE, FIRST, SECOND, LOCAL].map((id) => [id, null])),
    }),
  });
  expect(AtomRegistry.make().get(atom)).toBe(expected);
});
