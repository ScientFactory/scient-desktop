// oxlint-disable effecttsgo/node-builtin-import -- Workflow contract reads repository files.
import * as NodeFS from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";

describe("Agent release dispatch qualification", () => {
  it("selects only Scient on release dispatch and preserves scheduled recovery", () => {
    const caller = parse(
      NodeFS.readFileSync(
        new URL("../.github/workflows/managed-provider-runtime-updates.yml", import.meta.url),
        "utf8",
      ),
    );
    expect(caller.on.repository_dispatch.types).toEqual(["scient-agent-release-published"]);
    expect(caller.on.schedule).toEqual([{ cron: "17 */2 * * *" }]);
    expect(caller.jobs.provider.strategy.matrix.provider).toContain(
      `github.event_name == 'repository_dispatch' && '["scient"]'`,
    );
    expect(caller.jobs.provider.with.publish).toBe(
      "${{ github.ref == 'refs/heads/main' && !inputs.qualify_only }}",
    );
    const reusable = parse(
      NodeFS.readFileSync(
        new URL(
          "../.github/workflows/managed-provider-runtime-update-provider.yml",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    expect(reusable.jobs.publish.needs).toEqual(["discover", "qualify"]);
    const mirror = reusable.jobs.publish.steps.find((step: { run?: string }) =>
      step.run?.includes("check-managed-runtime-mirror"),
    );
    expect(mirror.run).toContain("--full");
    expect(reusable.jobs.publish.if).toContain("needs.qualify.result == 'success'");
  });
});
