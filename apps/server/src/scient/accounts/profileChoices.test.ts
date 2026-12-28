import { describe, expect, it } from "@effect/vitest";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { ThreadId } from "@t3tools/contracts/baseSchemas";

import { withoutProfile, withThreadChoice } from "./profileChoices.ts";

describe("withThreadChoice", () => {
  it("clears the conversation's own profile and keeps its site switches", () => {
    const threadId = ThreadId.make("thread-1");
    const work = BrowserProfileId.make("work");
    const at = "2026-11-09T12:00:00.000Z";
    const switched = withThreadChoice(
      { projects: {}, threads: {} },
      { threadId, profileId: work, url: "https://moodle.example.edu/" },
      at,
    );
    expect(switched.threads[threadId]).toEqual({
      profileId: work,
      sites: { "moodle.example.edu": { profileId: work, at } },
    });
    expect(withThreadChoice(switched, { threadId, profileId: null }, at).threads[threadId]).toEqual(
      { sites: { "moodle.example.edu": { profileId: work, at } } },
    );
  });
});

describe("withoutProfile", () => {
  it("forgets only the removed profile, never another the conversation chose", () => {
    const work = BrowserProfileId.make("work");
    const home = BrowserProfileId.make("home");
    const site = (profileId: BrowserProfileId) => ({ profileId, at: "2026-11-09T12:00:00.000Z" });
    expect(
      withoutProfile(
        {
          projects: { one: work, two: home },
          threads: {
            mixed: { profileId: work, sites: { "a.example": site(home), "b.example": site(work) } },
            own: { profileId: home, sites: { "b.example": site(work) } },
            gone: { profileId: work, sites: {} },
          },
        } as never,
        work,
      ),
    ).toEqual({
      projects: { two: home },
      threads: {
        mixed: { sites: { "a.example": site(home) } },
        own: { profileId: home, sites: {} },
      },
    });
  });
});
