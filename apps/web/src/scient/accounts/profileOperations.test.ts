import { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ atom: undefined as unknown }));
vi.mock("./accountsState", async () => {
  const { Atom } = await import("effect/reactivity");
  state.atom = Atom.make<unknown>(undefined);
  return { accountsState: { snapshot: () => state.atom } };
});
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: () => "", close: () => {} } }));

const { appAtomRegistry } = await import("~/rpc/atomRegistry");
const { operationOutcome, settledOperation } = await import("./profileOperations");

const operation = (extra: object = {}) =>
  ({
    operationId: "op-copy",
    kind: "copy",
    profileId: "profile-lab",
    into: "profile-home",
    at: "2026-11-26T10:00:00.000Z",
    until: "2026-11-26T11:00:00.000Z",
    ...extra,
  }) as never;

it("tells the person only once the work has ended, and what part of it didn't", async () => {
  const atom = state.atom as Atom.Writable<unknown>;
  appAtomRegistry.set(atom, AsyncResult.success({ profileOperations: [] }));
  const told = settledOperation(
    EnvironmentId.make("env-local"),
    operation({ server: { state: "done" }, desktop: { state: "pending" } }),
  );
  let settled: unknown;
  void told.then((value) => (settled = value));
  await Promise.resolve();
  // Still copying on the desktop: nothing is said yet.
  expect(settled).toBeUndefined();
  appAtomRegistry.set(
    atom,
    AsyncResult.success({
      profileOperations: [
        operation({
          server: { state: "done" },
          desktop: { state: "done", uncovered: ["bank.example"] },
        }),
      ],
    }),
  );
  const ended = await told;
  expect(operationOutcome(ended!)).toMatchObject({ partly: true });
  expect(operationOutcome(operation({ server: { state: "failed" } }))).toMatchObject({
    partly: true,
  });
  expect(operationOutcome(operation({ server: { state: "done" } }))).toEqual({
    partly: false,
    description: undefined,
  });
});
