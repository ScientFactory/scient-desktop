import { describe, expect, it } from "vite-plus/test";

import { promptsSentHere } from "./scientSentPrompts.ts";

const prompt = (
  threadId: string,
  threadCreatedAt: string,
  sentAt: string,
  text: string,
  imported = 0,
) => ({
  threadId,
  threadCreatedAt,
  sentAt,
  firstCharacter: text.slice(0, 1),
  textLength: text.length,
  imported,
});

describe("promptsSentHere", () => {
  it("counts a prompt once when forks carry copies of it", () => {
    const rows = [
      // The fork of a fork is read first: order must not decide which copy stays.
      prompt("fork-of-fork", "2026-09-09T09:51:00.000Z", "2026-09-07T05:48:10.123Z", "yes"),
      prompt("origin", "2026-09-07T05:40:00.000Z", "2026-09-07T05:48:10.123Z", "yes"),
      prompt("fork", "2026-09-07T06:50:00.000Z", "2026-09-07T05:48:10.123Z", "yes"),
      prompt("fork", "2026-09-07T06:50:00.000Z", "2026-09-07T07:00:00.000Z", "typed in the fork"),
    ];

    expect(promptsSentHere(rows).map((row) => [row.threadId, row.sentAt])).toEqual([
      ["origin", "2026-09-07T05:48:10.123Z"],
      ["fork", "2026-09-07T07:00:00.000Z"],
    ]);
  });

  it("keeps the copy when the thread it was sent in is gone", () => {
    const rows = [
      prompt("later-fork", "2026-10-01T14:03:00.000Z", "2026-09-29T11:11:00.500Z", "start"),
      prompt("first-fork", "2026-09-29T14:18:00.000Z", "2026-09-29T11:11:00.500Z", "start"),
    ];

    expect(promptsSentHere(rows).map((row) => row.threadId)).toEqual(["first-fork"]);
  });

  it("keeps different prompts apart", () => {
    const rows = [
      // The same word sent twice, at different moments.
      prompt("a", "2026-09-07T05:40:00.000Z", "2026-09-07T05:48:10.123Z", "yes"),
      prompt("a", "2026-09-07T05:40:00.000Z", "2026-09-07T05:49:30.000Z", "yes"),
      // The same moment in other threads, with another length or another first character.
      prompt("b", "2026-09-07T05:41:00.000Z", "2026-09-07T05:48:10.123Z", "no"),
      prompt("c", "2026-09-07T05:42:00.000Z", "2026-09-07T05:48:10.123Z", "now"),
    ];

    expect(promptsSentHere(rows)).toHaveLength(4);
  });

  it("leaves out imported prompts, and a fork's copies of them", () => {
    const rows = [
      // The fork holds the copy without the import's mark.
      prompt("fork", "2026-08-11T06:42:00.000Z", "2026-08-05T10:49:57.249Z", "from another app"),
      prompt(
        "import",
        "2026-08-11T06:34:00.000Z",
        "2026-08-05T10:49:57.249Z",
        "from another app",
        1,
      ),
      prompt("import", "2026-08-11T06:34:00.000Z", "2026-08-11T06:40:00.000Z", "typed after it"),
    ];

    expect(promptsSentHere(rows).map((row) => [row.threadId, row.sentAt])).toEqual([
      ["import", "2026-08-11T06:40:00.000Z"],
    ]);
  });
});
