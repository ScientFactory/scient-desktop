import { expect, it, vi } from "vite-plus/test";

import { createCdpRelayConnection, type CdpRelayTarget } from "./CdpRelay.ts";

it("gives a client its own session on an out-of-process frame, and on nothing else", async () => {
  const send = vi.fn<CdpRelayTarget["send"]>(async () => ({ documents: [] }));
  const written: Array<Record<string, unknown>> = [];
  const relay = createCdpRelayConnection(
    {
      send,
      targetId: async () => "GUEST-TARGET",
      frameSession: (targetId) => (targetId === "FRAME-TARGET" ? "FRAME-SESSION" : undefined),
      url: () => "https://example.com/",
      title: () => "Fixture",
      userAgent: () => "Electron",
      setDownloadDirectory: () => {},
      receivesScreencast: () => true,
      ackScreencastFrame: () => {},
    },
    (raw) => written.push(JSON.parse(raw)),
    () => {},
  );
  // Each relay reply resolves after a few microtasks; one macrotask lets them all land.
  // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a zero-delay macrotask boundary, not a wait for time
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const reply = (id: number) => written.find((message) => message["id"] === id);
  relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
  relay.receive(JSON.stringify({ id: 2, method: "Target.attachToBrowserTarget" }));
  await settle();
  const browserSession = (reply(2)!["result"] as { sessionId: string }).sessionId;
  for (const [id, targetId] of [
    [3, "FRAME-TARGET"],
    [4, "ELSEWHERE"],
  ] as const)
    relay.receive(
      JSON.stringify({
        id,
        method: "Target.attachToTarget",
        params: { targetId, flatten: true },
        sessionId: browserSession,
      }),
    );
  await settle();
  const own = (reply(3)!["result"] as { sessionId: string }).sessionId;
  expect(reply(4)).toHaveProperty("error");
  const snapshot = (id: number) =>
    relay.receive(
      JSON.stringify({
        id,
        method: "DOMSnapshot.captureSnapshot",
        params: { computedStyles: [] },
        sessionId: own,
      }),
    );
  // Its commands go to the frame's own debugger session, its replies to the client's session.
  snapshot(5);
  await settle();
  expect(send).toHaveBeenLastCalledWith(
    "DOMSnapshot.captureSnapshot",
    { computedStyles: [] },
    "FRAME-SESSION",
    undefined,
  );
  expect(reply(5)).toEqual({ id: 5, result: { documents: [] }, sessionId: own });
  // The frame's events reach the client's session on it too, as well as the frame's own.
  const nodes = { parentId: 7, nodes: [] };
  const delivered = () =>
    written
      .filter((message) => message["method"] === "DOM.setChildNodes")
      .map((message) => message["sessionId"]);
  relay.event("DOM.setChildNodes", nodes, "FRAME-SESSION");
  relay.event("DOM.setChildNodes", nodes, "OTHER-FRAME-SESSION");
  expect(delivered()).toEqual(["FRAME-SESSION", own, "OTHER-FRAME-SESSION"]);
  // Detached, it reaches the frame no more.
  relay.receive(
    JSON.stringify({
      id: 6,
      method: "Target.detachFromTarget",
      params: { sessionId: own },
      sessionId: browserSession,
    }),
  );
  await settle();
  expect(reply(6)).toEqual({ id: 6, result: {}, sessionId: browserSession });
  snapshot(7);
  await settle();
  expect(send.mock.lastCall?.[2]).not.toBe("FRAME-SESSION");
  relay.event("DOM.setChildNodes", nodes, "FRAME-SESSION");
  expect(delivered()).toEqual(["FRAME-SESSION", own, "OTHER-FRAME-SESSION", "FRAME-SESSION"]);
});
