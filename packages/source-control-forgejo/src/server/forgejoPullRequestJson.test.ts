import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  // SCIENT-FORK:START forgejo-warning-outcome
  ForgejoStatus,
  forgejoChecks,
  // SCIENT-FORK:END forgejo-warning-outcome
} from "./forgejoPullRequestJson.ts";

// SCIENT-FORK:START forgejo-warning-outcome — moved here from the server's watch tests, which can
// no longer import the reader: a warning stays pending on the wire and carries its outcome.
const decodeForgejoStatus = Schema.decodeSync(ForgejoStatus);
describe("forgejoChecks", () => {
  it("reads a warning status as pending with a warning outcome", () => {
    const [warning] = forgejoChecks(
      [
        decodeForgejoStatus({
          context: "lint",
          status: "warning",
          description: "finished with warnings",
          target_url: null,
          updated_at: "2026-10-11T00:00:00Z",
        }),
      ],
      "https://forgejo.test/acme/web/pulls/1",
    );
    assert.deepStrictEqual(warning, {
      name: "lint",
      status: "pending",
      outcome: "warning",
      description: "finished with warnings",
      url: null,
    });
  });
});
// SCIENT-FORK:END forgejo-warning-outcome
