// oxlint-disable effecttsgo/node-builtin-import -- This contract test reads a repository workflow file.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";

function workflow(name: string) {
  return parse(
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "../.github/workflows", name), "utf8"),
  );
}

describe("managed provider runtime update workflow", () => {
  it("gives GitHub CLI the least-privilege release app token during publication", () => {
    const workflow = NodeFS.readFileSync(
      NodePath.join(
        import.meta.dirname,
        "../.github/workflows/managed-provider-runtime-update-provider.yml",
      ),
      "utf8",
    );
    const publishStep =
      workflow
        .split("      - name: Merge and publish the qualified provider\n")[1]
        ?.split(/^      - name:/mu)[0] ?? "";

    expect(publishStep).toContain("GH_TOKEN: ${{ steps.app-token.outputs.token }}");
    expect(publishStep).toContain('gh api "/users/${APP_SLUG}[bot]"');
  });

  it("qualifies one Antigravity channel through the native CLI and ACP installers", () => {
    const caller = workflow("managed-provider-runtime-updates.yml");
    const qualify = workflow("managed-provider-runtime-update-provider.yml").jobs.qualify;
    const options = caller.on.workflow_dispatch.inputs.provider.options;
    expect(options).toContain("antigravity");
    expect(options).not.toContain("antigravityAcp");
    expect(caller.jobs.provider.strategy.matrix.provider).not.toContain("antigravityAcp");
    expect(qualify.strategy.matrix.runner).toContain("macos-15-intel");
    const steps = qualify.steps.filter((step: { run?: string }) =>
      step.run?.includes("qualify-antigravity-acp-catalog.ts"),
    );
    expect(steps.map((step: { if: string }) => step.if)).toEqual([
      "inputs.provider == 'antigravity'",
      "inputs.provider == 'antigravity' && runner.os == 'Linux'",
    ]);
    expect(steps[1].run).toContain("alpine@sha256:");
    expect(steps[1].run).toContain("qualify-managed-runtime-catalog.ts --provider antigravity");
  });

  it("keeps feature-branch qualification read-only and pins the caller's exact source", () => {
    const caller = workflow("managed-provider-runtime-updates.yml");
    const reusable = workflow("managed-provider-runtime-update-provider.yml");
    expect(caller.jobs.provider.with.publish).toBe(
      "${{ github.ref == 'refs/heads/main' && !inputs.qualify_only }}",
    );
    expect(reusable.on.workflow_call.inputs.publish.default).toBe(false);
    expect(reusable.permissions).toEqual({ contents: "read" });
    expect(reusable.jobs.publish.if).toBe(
      "inputs.publish && github.ref == 'refs/heads/main' && needs.discover.outputs.changed == 'true' && needs.qualify.result == 'success'",
    );
    expect(reusable.jobs.discover.steps[0].with.ref).toBe(
      "${{ inputs.publish && github.ref == 'refs/heads/main' && 'main' || github.sha }}",
    );
    expect(reusable.jobs.qualify.steps[0].with.ref).toBe(
      "${{ needs.discover.outputs.source_sha }}",
    );
    expect(
      reusable.jobs.discover.steps.some((step: { uses?: string }) =>
        step.uses?.includes("create-github-app-token"),
      ),
    ).toBe(false);
    expect(
      reusable.jobs.qualify.steps.some((step: { uses?: string }) =>
        step.uses?.includes("create-github-app-token"),
      ),
    ).toBe(false);
  });
});
