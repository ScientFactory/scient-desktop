import { it, expect } from "vite-plus/test";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { openAppWindow, sharedLocalStorage, stubGlobals } from "../../../test/scientAppWindows";
import "../../../test/scientWindowPackages";
// Loaded here so the first transform does not count toward a test's time.
import "../../closedViewStore";

it("orders asynchronous closes by intent and prevents a stale window resurrecting a restore", async () => {
  const storage = sharedLocalStorage();
  const queues = new Map<string, Promise<unknown>>();
  const request = (name: string, work: () => Promise<unknown>) => {
    const result = (queues.get(name) ?? Promise.resolve()).then(work);
    queues.set(name, result);
    return result;
  };
  using _globals = stubGlobals({
    navigator: { platform: "MacIntel", userAgent: "test", locks: { request } },
  });
  const app = () =>
    openAppWindow(storage, async () => {
      Object.assign(window, { desktopBridge: {} });
      return import("../../closedViewStore");
    });
  const view = (id: string) =>
    ({
      kind: "panel-tab",
      threadRef: scopeThreadRef("env" as EnvironmentId, ThreadId.make(id)),
      surface: { kind: "diff", id: "diff" },
    }) as const;
  using a = await app();
  using b = await app();
  const first = a.module.useClosedViewStore;
  const second = b.module.useClosedViewStore;
  const later = second.getState().remember(view("later"), 2);
  const earlier = first.getState().remember(view("earlier"), 1);
  first.getState().remember(
    {
      ...view("earlier"),
      surface: { kind: "scient", module: "new-tab", id: "scient:new-tab:scratch" },
    },
    3,
  );
  await a.module.reopenInOrder(async () => {
    expect(first.getState().entries.map((e) => e.id)).toEqual([later, earlier]);
    first.getState().remove(later);
  });
  const navigating = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  const blocked = a.module.reopenInOrder(async () => {
    return {
      id: later,
      navigate: async () => {
        navigating.resolve();
        await unblock.promise;
      },
    };
  });
  await navigating.promise;
  second.getState().remember(view("next"), 3);
  await b.module.reopenInOrder(async () => {
    expect(second.getState().entries.map((e) => e.threadRef.threadId)).toEqual(["next", "earlier"]);
  });
  unblock.resolve();
  await blocked;
});
