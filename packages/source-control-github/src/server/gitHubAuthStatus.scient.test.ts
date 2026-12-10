import { assert, it } from "@effect/vitest";

import { parseGitHubAuthStatus } from "./gitHubAuthStatus.ts";

it("keeps gh's result for each login, so a refusal is told apart from no answer", () => {
  const status = parseGitHubAuthStatus(
    JSON.stringify({
      hosts: {
        "github.com": [
          { state: "success", active: true, host: "github.com", login: "signed-in" },
          {
            state: "error",
            active: false,
            host: "github.com",
            login: "refused",
            error: "The token in keyring is invalid.",
          },
          {
            state: "error",
            active: false,
            host: "github.com",
            login: "offline",
            error: 'Get "https://api.github.com/": dial tcp: lookup api.github.com: no such host',
          },
          { state: "timeout", active: false, host: "github.com", login: "slow" },
        ],
      },
    }),
  );
  assert.deepStrictEqual(
    status.accounts.map(({ account, state, authenticated }) => [account, state, authenticated]),
    [
      ["signed-in", "success", true],
      ["refused", "error", false],
      ["offline", "error", false],
      ["slow", "timeout", false],
    ],
  );
});
