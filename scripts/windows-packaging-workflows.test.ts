// @effect-diagnostics nodeBuiltinImport:off -- qualification graph tests read checked-in workflows.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import * as YAML from "yaml";

it("requires applicable Windows qualification through the single Check gate", () => {
  const ci = YAML.parse(
    NodeFS.readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"),
  );
  expect(ci.jobs).toMatchObject({
    changes: {
      outputs: {
        windows_changed:
          "${{ (github.event_name != 'pull_request' && github.event_name != 'merge_group') && 'true' || steps.packaging.outputs.changed }}",
        remote_server_changed:
          "${{ (github.event_name != 'pull_request' && github.event_name != 'merge_group') && 'true' || steps.packaging.outputs.remote_server_changed }}",
        windows_overleaf:
          "${{ (github.event_name != 'pull_request' && github.event_name != 'merge_group') && 'true' || steps.windows_overleaf.outputs.changed }}",
      },
    },
    windows_packaging: {
      needs: ["queue_ci", "changes"],
      if: "${{ !cancelled() && needs.queue_ci.outputs.reused != 'true' && needs.changes.outputs.windows_changed != 'false' }}",
      uses: "./.github/workflows/windows-packaging.yml",
    },
    remote_server_packaging: {
      needs: ["queue_ci", "changes"],
      if: "${{ !cancelled() && needs.queue_ci.outputs.reused != 'true' && needs.changes.outputs.remote_server_changed != 'false' }}",
      uses: "./.github/workflows/remote-server-packaging.yml",
    },
    overleaf_windows: {
      needs: ["queue_ci", "changes"],
      if: "${{ !cancelled() && needs.queue_ci.outputs.reused != 'true' && needs.changes.outputs.windows_overleaf != 'false' }}",
    },
    check: {
      name: "Check",
      if: "${{ always() }}",
      needs: expect.arrayContaining([
        "changes",
        "windows_packaging",
        "remote_server_packaging",
        "overleaf_windows",
      ]),
    },
  });
  const gate = ci.jobs.check.steps.find(
    (step: { name?: string }) => step.name === "Require applicable native qualification",
  );
  expect(gate.env).toMatchObject({
    WINDOWS_DETECTION_RESULT: "${{ needs.changes.result }}",
    WINDOWS_CHANGED: "${{ needs.changes.outputs.windows_changed }}",
    // A failure the flake quarantine accepted counts as passed (docs/operations/ci-flakes.md).
    WINDOWS_NATIVE_RESULT:
      "${{ steps.quarantine.outputs.ok == 'true' && needs.windows_packaging.result == 'failure' && 'success' || needs.windows_packaging.result }}",
    REMOTE_SERVER_CHANGED: "${{ needs.changes.outputs.remote_server_changed }}",
    REMOTE_SERVER_RESULT:
      "${{ steps.quarantine.outputs.ok == 'true' && needs.remote_server_packaging.result == 'failure' && 'success' || needs.remote_server_packaging.result }}",
    WINDOWS_OVERLEAF_DETECTION_RESULT: "${{ needs.changes.result }}",
    WINDOWS_OVERLEAF_CHANGED: "${{ needs.changes.outputs.windows_overleaf }}",
    WINDOWS_OVERLEAF_RESULT:
      "${{ steps.quarantine.outputs.ok == 'true' && needs.overleaf_windows.result == 'failure' && 'success' || needs.overleaf_windows.result }}",
  });
  expect(gate.run).toContain("node .github/scripts/windows-packaging-ci-gate.mjs check");
  expect(gate.run).toContain("node .github/scripts/compute-ci-gate.mjs check");
  expect(gate.run).toContain("node .github/scripts/overleaf-windows-ci-gate.mjs check");
});
