import { assert, describe, it } from "@effect/vitest";

import { parseProcessUse, summarizeProcesses } from "./ResourceRecord.ts";

const MB_IN_KB = 1024;

describe("summarizeProcesses", () => {
  it("groups by executable name, Scient's descendants apart from the machine", () => {
    const table = parseProcessUse(
      [
        `  100     1 ${200 * MB_IN_KB} /Applications/Scient.app/Contents/MacOS/Scient Helper`,
        `  200   100 ${900 * MB_IN_KB} /Users/someone/.local/bin/claude`,
        `  201   200 ${300 * MB_IN_KB} /usr/bin/git`,
        `  202   200 ${100 * MB_IN_KB} /usr/bin/git`,
        `  300     1 ${4000 * MB_IN_KB} /usr/bin/git`,
        `  400     1 ${50 * MB_IN_KB} launchd`,
        "",
      ].join("\n"),
    );
    assert.deepStrictEqual(summarizeProcesses(table, 100), {
      scient: {
        count: 3,
        mb: 1300,
        largest: [
          { name: "claude", count: 1, mb: 900 },
          { name: "git", count: 2, mb: 400 },
        ],
      },
      machine: {
        count: 6,
        largest: [
          { name: "git", count: 3, mb: 4400 },
          { name: "claude", count: 1, mb: 900 },
          { name: "Scient Helper", count: 1, mb: 200 },
          { name: "launchd", count: 1, mb: 50 },
        ],
      },
    });
  });
});
