import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ForgejoStatus, forgejoChecks } from "./forgejoPullRequestJson.ts";

// A Forgejo warning status stays pending on the wire and carries a warning outcome.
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
