// @effect-diagnostics nodeBuiltinImport:off -- This contract test reads a repository workflow file.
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
