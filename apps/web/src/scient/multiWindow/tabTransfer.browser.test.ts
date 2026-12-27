import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { fakeTimers } from "../../../test/render";
import type { AppRouter } from "../../router";
import { useRightPanelStore } from "../../rightPanelStore";
import { startTabTransfers } from "./tabTransfer";
import { consumePreviewTakeover } from "./previewHostOwnership";

it("rolls back an unregistered guest without recording a close", () => {
  const ref = scopeThreadRef("env" as EnvironmentId, ThreadId.make("moving"));
  const key = scopedThreadKey(ref);
  const store = useRightPanelStore;
  const before = store.getState();
  const postMessage = vi.fn();
  const channel = { postMessage, onmessage: (_event: { data: unknown }) => {} };
  using _timers = fakeTimers();
  vi.setSystemTime(1000);
  try {
    vi.stubGlobal("desktopBridge", { additionalAppWindow: true });
    vi.stubGlobal("BroadcastChannel", function BroadcastChannel() {
      return channel;
    });
    store.getState().open(ref, "diff");
    const original = store.getState().byThreadKey[key];
    const revisions = store.getState().closeRevisionByThreadKey;
    startTabTransfers({} as AppRouter, "ticket");
    const ready = postMessage.mock.calls[0]![0];
    channel.onmessage({
      data: {
        ...ready,
        type: "offer",
        expires: 1500,
        offer: {
          ref,
          surface: { id: "browser:incoming", kind: "preview", resourceId: "incoming" },
          needsGuest: true,
          route: "/",
        },
      },
    });
    expect(store.getState().byThreadKey[key]?.activeSurfaceId).toBe("browser:incoming");
    vi.advanceTimersByTime(600);
    expect(store.getState().byThreadKey[key]).toEqual(original);
    expect(store.getState().closeRevisionByThreadKey).toBe(revisions);
    expect(consumePreviewTakeover("incoming")).toBe(false);
    expect(postMessage).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    store.setState(before, true);
  }
});
