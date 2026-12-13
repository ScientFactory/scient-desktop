import { expect, it } from "vitest";
import {
  canPreviewPodcastOpening,
  finishPodcastContinuation,
  reviewPodcastScript,
} from "./podcastScriptWriter";
import { defaultEpisode, type PodcastVersion } from "./podcastVersions";

function twoHosts(script: string): PodcastVersion {
  return {
    stem: "Soil sampling__12345678",
    settings: { ...defaultEpisode, hosts: 2 },
    focus: "",
    sources: [],
    library: [],
    script,
  };
}

it("returns malformed one-click dialogue intact and accepts the repaired script", () => {
  const original = twoHosts("Unassigned intro.\nHost 1: Here is what we measured.");
  const { episode, issue } = reviewPodcastScript(original);
  expect(episode.script).toBe(original.script);
  expect(issue).toContain('Unassigned dialogue on line 1. Start turns with "Host 1:" or "Host 2:"');
  expect(canPreviewPodcastOpening(episode)).toBe(false);
  expect(reviewPodcastScript(twoHosts("Host 1: Here is what we measured.")).issue).toContain(
    "spoken text for both hosts",
  );
  expect(
    reviewPodcastScript(
      twoHosts("Host 1: Here is what we measured.\nHost 2: Here are the results."),
    ).issue,
  ).toBeUndefined();
});

it("blocks saving a malformed continuation while returning the complete draft for editing", async () => {
  const opening = twoHosts("Host 1: Welcome.\nHost 2: Let's review the evidence.");
  const writing = Promise.withResolvers<string>();
  const { completed, remainderForAudio } = finishPodcastContinuation(opening, writing.promise);
  const narration = remainderForAudio();
  const blocked = expect(narration).rejects.toThrow(/unexpected speaker label "Host 3"/iu);
  expect(canPreviewPodcastOpening(opening)).toBe(true);
  const remainder = "Host 3: These are the results.\n\nHost 2: Let’s discuss them.";
  writing.resolve(remainder);
  const result = await completed;
  expect(result.episode.script).toBe(opening.script + "\n\n" + remainder);
  expect(result.issue).toContain("on line 4");
  await blocked;
});

it("allows a valid opening to preview while waiting for the second speaker", async () => {
  const opening = twoHosts("Host 1: Welcome.");
  const writing = Promise.withResolvers<string>();
  const { completed, remainderForAudio } = finishPodcastContinuation(opening, writing.promise);
  const audio = remainderForAudio();
  expect(canPreviewPodcastOpening(opening)).toBe(true);
  const remainder = "Host 2: Here are the results.";
  writing.resolve(remainder);
  await expect(audio).resolves.toBe(remainder);
  await expect(completed).resolves.toEqual({
    episode: twoHosts(opening.script + "\n\n" + remainder),
    issue: undefined,
  });
});

it("locates unassigned continuation text in the full review draft", async () => {
  const opening = twoHosts("Host 1: Welcome.\nHost 2: Let's review the evidence.");
  const remainder = "The sample was small.\nHost 1: Here are the results.";
  const { completed, remainderForAudio } = finishPodcastContinuation(
    opening,
    Promise.resolve(remainder),
  );
  await expect(remainderForAudio()).rejects.toThrow(/unassigned dialogue on line 4/iu);
  await expect(completed).resolves.toMatchObject({
    episode: { script: opening.script + "\n\n" + remainder },
    issue: expect.stringContaining("Unassigned dialogue on line 4"),
  });
});
