import { describe, expect, it } from "@effect/vitest";

import {
  analyticsPackageName,
  analyticsRequirementName,
  analyticsRuntimeOrigin,
  analyticsRuntimeVersion,
  missingPythonModule,
} from "./computeFacts.ts";
import { normalizeInheritedEvent } from "./contract.ts";

const context = { appVersion: "0.7.0", buildChannel: "stable" } as const;

describe("compute facts", () => {
  it.each([
    ["conda: patient-study-2026", "conda"],
    ["pixi: default", "pixi"],
    [".venv", "venv"],
    ["venv/", "venv"],
    ["Kernel: lab-private", "jupyter-kernel"],
    ["Homebrew", "homebrew"],
    ["python.org", "python-org"],
    ["Apple developer tools", "apple"],
    [undefined, "none"],
    ["/Users/someone/envs/x", "other"],
  ] as const)("reports origin %s as %s, never its own name", (label, origin) => {
    expect(analyticsRuntimeOrigin(label)).toBe(origin);
  });

  it("keeps a runtime version as major.minor only", () => {
    expect(analyticsRuntimeVersion("3.12.4")).toBe("3.12");
    expect(analyticsRuntimeVersion("4.4.1")).toBe("4.4");
    expect(analyticsRuntimeVersion("3.13.0rc1")).toBe("3.13");
    expect(analyticsRuntimeVersion("unknown")).toBeUndefined();
    expect(analyticsRuntimeVersion("/usr/bin/python3")).toBeUndefined();
  });

  it("names only public packages, by the name a person installs", () => {
    expect(analyticsPackageName("sklearn")).toBe("scikit-learn");
    expect(analyticsPackageName("PIL")).toBe("pillow");
    expect(analyticsPackageName("Scikit_Learn")).toBe("scikit-learn");
    expect(analyticsPackageName("pandas>=2.1")).toBe("pandas");
    expect(analyticsPackageName("dask[array]")).toBe("dask");
    expect(analyticsPackageName("mpl_toolkits.mplot3d")).toBeUndefined();
    expect(analyticsPackageName("mylab_patient_utils")).toBeUndefined();
    expect(analyticsPackageName("git+https://example.invalid/private.git")).toBeUndefined();
    // An import name is another package on the index, so an install request is not mapped.
    expect(analyticsPackageName("docx")).toBe("python-docx");
    expect(analyticsRequirementName("docx")).toBeUndefined();
    expect(analyticsRequirementName("python-docx")).toBe("python-docx");
    // Names every object inherits are not on any list.
    expect(analyticsPackageName("constructor")).toBeUndefined();
    expect(analyticsRuntimeOrigin("constructor")).toBe("other");
    expect(missingPythonModule("No module named 'sklearn'")).toBe("sklearn");
    expect(missingPythonModule("No module named 'torch.nn'")).toBe("torch.nn");
    expect(analyticsPackageName(missingPythonModule("No module named 'torch.nn'"))).toBe("torch");
    expect(missingPythonModule("cannot import name 'x' from 'y'")).toBeUndefined();
  });

  it("drops unlisted package names and labels at the contract, whoever records them", () => {
    const event = normalizeInheritedEvent(
      "scient.operation.failed",
      {
        operationKind: "compute-package-install",
        packageName: "mylab_patient_utils",
        missingPackage: "pandas",
        runtimeOrigin: "conda: patient-study",
        runtimeVersion: "3.12.4",
        sessionKind: "PRIVATE",
        failureCategory: "package-conflict",
      },
      context,
    );
    expect(event?.properties).toMatchObject({
      packageListed: false,
      missingPackage: "pandas",
      missingPackageListed: true,
      runtimeVersion: "3.12",
      failureCategory: "package-conflict",
    });
    expect(event?.properties).not.toHaveProperty("packageName");
    expect(event?.properties).not.toHaveProperty("runtimeOrigin");
    expect(event?.properties).not.toHaveProperty("sessionKind");
    expect(JSON.stringify(event)).not.toMatch(/patient|PRIVATE/u);
  });

  it("buckets idle time and names only known languages and steps", () => {
    const properties = (input: Readonly<Record<string, unknown>>) =>
      normalizeInheritedEvent(
        "compute.session.ended",
        { endReason: "reclaimed", ...input },
        context,
      )?.properties;
    expect(
      [599_999, 600_000, 3_600_000, 21_600_000, 86_400_000].map(
        (idleMs) => properties({ idleMs })?.idleBucket,
      ),
    ).toEqual(["under-10m", "10m-1h", "1h-6h", "6h-24h", "over-24h"]);
    expect(properties({ idleMs: "PRIVATE", language: "patient-study-kernel" })).toMatchObject({
      endReason: "reclaimed",
      language: "other",
    });
    expect(properties({ idleMs: 1 })).not.toHaveProperty("idleMs");
    expect(properties({ failureStep: "handshake" })).toHaveProperty("failureStep", "handshake");
    expect(properties({ failureStep: "/private" })).not.toHaveProperty("failureStep");
    expect(properties({ endReason: "idle-timeout" })).toHaveProperty("endReason", "unknown");
  });

  it("closes every field of a session end", () => {
    const event = normalizeInheritedEvent(
      "compute.session.ended",
      {
        endReason: "kernel-exited",
        durationMs: 120_000,
        language: "python",
        failureOwner: "unknown",
        failureCategory: "kernel-exited",
        lostReason: "The kernel process exited at /private/x",
        workingDirectory: "/Users/someone/project",
      },
      context,
    );
    expect(event).toMatchObject({
      privacyLevel: "product",
      properties: {
        endReason: "kernel-exited",
        durationBucket: "1-3m",
        failureCategory: "kernel-exited",
      },
    });
    expect(JSON.stringify(event)).not.toMatch(/private|someone/u);
  });
});
