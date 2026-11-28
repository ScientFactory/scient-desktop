import { describe, expect, it } from "@effect/vitest";

import { docReaderTests, workflowContractTests } from "./check-changed.ts";

describe("check:changed Scient doc-reader and workflow contract selection", () => {
  it("maps Scient doc-reader and flake-register files to their consumer tests", () => {
    expect(docReaderTests(["docs/user/scient-connect-troubleshooting.md"])).toEqual([
      "apps/server/src/cloud/ConnectReachability.test.ts",
    ]);
    expect(docReaderTests(["docs/internals/t3-connect-troubleshooting.md"])).toEqual([
      "apps/server/src/cloud/ConnectReachability.test.ts",
    ]);
    expect(docReaderTests(["docs/fixtures/scient-chat-plotly.md"])).toEqual([
      "apps/web/src/scient/visualizations/plotlySpec.test.ts",
    ]);
    expect(docReaderTests(["docs/operations/ci-flakes.md"])).toEqual([
      ".github/scripts/ci-quarantine.test.cjs",
    ]);
    expect(docReaderTests(["apps/desktop/src/ipc/DesktopIpcHandlers.ts"])).toEqual([
      "apps/web/src/scient/documentExport/documentPdfExportSeam.test.ts",
    ]);
    expect(docReaderTests(["scripts/qualify-linux-packaged-runtime.mjs"])).toEqual([
      ".github/scripts/linux-packaging-probe.test.mjs",
    ]);
  });

  it("selects workflow and soundness contract tests when workflows or CI gates change", () => {
    expect(workflowContractTests([".github/workflows/ci.yml"])).toEqual(
      expect.arrayContaining([
        "scripts/ci-workflows.test.ts",
        "scripts/ci-gate-soundness.test.ts",
        "scripts/compute-ci-workflows.test.ts",
        "scripts/windows-packaging-workflows.test.ts",
      ]),
    );
    expect(workflowContractTests([".github/scripts/lockfile-impact.mjs"])).toEqual([
      "scripts/ci-workflows.test.ts",
      "scripts/ci-gate-soundness.test.ts",
    ]);
    expect(workflowContractTests(["apps/web/src/App.tsx"])).toEqual([]);
  });
});
