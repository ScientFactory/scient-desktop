import { expect, it, vi } from "vite-plus/test";

import { createCdpRelayConnection, type CdpRelayTarget } from "./CdpRelay.ts";

it("gives a client its own session on an out-of-process frame, and on nothing else", async () => {
  const send = vi.fn<CdpRelayTarget["send"]>(async () => ({ documents: [] }));
  const replies = new Map<number, (message: Record<string, unknown>) => void>();
  const delivered: unknown[] = [];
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
    (raw) => {
      const message = JSON.parse(raw) as Record<string, unknown>;
      if (typeof message.id === "number") replies.get(message.id)?.(message);
      if (message.method === "DOM.setChildNodes") delivered.push(message.sessionId);
    },
    () => {},
  );
  const command = (id: number, method: string, params?: object, sessionId?: string) => {
    const reply = Promise.withResolvers<Record<string, unknown>>();
    replies.set(id, reply.resolve);
    relay.receive(JSON.stringify({ id, method, params, sessionId }));
    return reply.promise;
  };
  const [, browser] = await Promise.all([
    command(1, "Target.setAutoAttach", {}),
    command(2, "Target.attachToBrowserTarget"),
  ]);
  const browserSession = (browser.result as { sessionId: string }).sessionId;
  const attach = (id: number, targetId: string) =>
    command(id, "Target.attachToTarget", { targetId, flatten: true }, browserSession);
  const [frame, elsewhere] = await Promise.all([attach(3, "FRAME-TARGET"), attach(4, "ELSEWHERE")]);
  const own = (frame.result as { sessionId: string }).sessionId;
  expect(elsewhere).toHaveProperty("error");
  const snapshot = (id: number) =>
    command(id, "DOMSnapshot.captureSnapshot", { computedStyles: [] }, own);
  // Its commands go to the frame's own debugger session, its replies to the client's session.
  expect(await snapshot(5)).toEqual({ id: 5, result: { documents: [] }, sessionId: own });
  expect(send).toHaveBeenLastCalledWith(
    "DOMSnapshot.captureSnapshot",
    { computedStyles: [] },
    "FRAME-SESSION",
    undefined,
  );
  // The frame's events reach the client's session on it too, as well as the frame's own.
  const nodes = { parentId: 7, nodes: [] };
  relay.event("DOM.setChildNodes", nodes, "FRAME-SESSION");
  relay.event("DOM.setChildNodes", nodes, "OTHER-FRAME-SESSION");
  expect(delivered).toEqual(["FRAME-SESSION", own, "OTHER-FRAME-SESSION"]);
  // Detached, it reaches the frame no more.
  const detached = await command(6, "Target.detachFromTarget", { sessionId: own }, browserSession);
  expect(detached).toEqual({ id: 6, result: {}, sessionId: browserSession });
  await snapshot(7);
  expect(send.mock.lastCall?.[2]).not.toBe("FRAME-SESSION");
  relay.event("DOM.setChildNodes", nodes, "FRAME-SESSION");
  expect(delivered).toEqual(["FRAME-SESSION", own, "OTHER-FRAME-SESSION", "FRAME-SESSION"]);
});
