import { expect, it, vi } from "vitest";
import { openDesktopPodcastNarrator } from "./desktopPodcastNarrator";

it("reopens an expired narrator once and disposes the replacement", async () => {
  using fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ id: "expired" }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ id: "replacement" }))
    .mockResolvedValueOnce(new Response("audio"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const voice = await openDesktopPodcastNarrator("chatterbox", new AbortController().signal);
  expect(new TextDecoder().decode(await voice.synthesize("Hello", "en", "first"))).toBe("audio");
  voice.dispose();
  expect(
    fetch.mock.calls.slice(-2).map(([url, init]) => [String(url).split("/").at(-1), init?.method]),
  ).toEqual([
    ["replacement", "POST"],
    ["replacement", "DELETE"],
  ]);
});
