import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  ComputeLanguageId,
  type ComputeLanguageRuntimeInventory,
  type ComputeManagedRuntimeStatus,
} from "@t3tools/contracts/scient-compute";
import {
  computeCurrentRuntimeSummary,
  computeLanguagePrimaryAction,
  computeManagedPrimaryAction,
  defaultComputeInstallation,
  selectExistingComputeInstallation,
  computeRuntimePickerLabel,
} from "./computeInstallationSettingsModel";

const status: ComputeManagedRuntimeStatus = {
  installed: true,
  selection: "managed",
  updateAvailable: false,
  runtimeVersion: "Python 3.12.13",
  toolkitRevision: null,
  generationId: "g1",
  operation: null,
  failureMessage: null,
};
const inventory: ComputeLanguageRuntimeInventory = {
  descriptor: {
    languageId: ComputeLanguageId.make("python"),
    displayName: "Python",
    sourceExtensions: [".py"],
    capabilities: [],
  },
  configuredExecutable: "/system/python",
  managedRuntime: status,
  toolkits: [],
  failureMessage: null,
  installations: [
    { executable: "/managed/python", source: "managed", version: "3.12.13", problem: null },
    {
      executable: "/system/python",
      source: "path",
      version: null,
      problem: null,
      configured: true,
    },
  ],
};

describe("installation selection", () => {
  it("distinguishes matching bin/python suffixes across equivalent system sources", () => {
    const installations = [
      { ...inventory.installations[1]!, executable: "/env/a/bin/python", source: "path" as const },
      {
        ...inventory.installations[1]!,
        executable: "/env/b/bin/python",
        source: "conventional" as const,
      },
    ];
    expect(
      installations.map((installation) =>
        computeRuntimePickerLabel(installation, "Python", installations),
      ),
    ).toEqual(["Python · System · a/bin/python", "Python · System · b/bin/python"]);
    expect(computeRuntimePickerLabel({ ...installations[0]! }, "Python", [installations[0]!])).toBe(
      "Python · System",
    );
  });

  it("derives setup actions from managed ownership and status", () => {
    expect(computeManagedPrimaryAction(null)).toBe("install");
    expect(computeManagedPrimaryAction({ ...status, installed: false })).toBe("install");
    expect(computeManagedPrimaryAction({ ...status, selection: "existing" })).toBe("use-managed");
    expect(computeManagedPrimaryAction(status)).toBe("use-managed");
    expect(computeManagedPrimaryAction({ ...status, failureMessage: "broken" })).toBe("repair");
    expect(
      computeManagedPrimaryAction({
        ...status,
        failure: {
          reason: "remove-failed",
          action: "remove",
          summary: "Scientific Python could not be removed",
          detail: "Permission denied",
        },
        failureMessage: "Permission denied",
      }),
    ).toBe("use-managed");
  });

  it("uses managed precedence only for Python, independently of an existing path", () => {
    const preference = { executable: "/system/python" };
    expect(defaultComputeInstallation(inventory, preference, status)?.source).toBe("managed");
    expect(
      defaultComputeInstallation(inventory, preference, { ...status, selection: "existing" })
        ?.source,
    ).toBe("path");
    const matlab = {
      ...inventory,
      descriptor: { ...inventory.descriptor, languageId: ComputeLanguageId.make("matlab") },
    };
    expect(defaultComputeInstallation(matlab, preference, status)?.source).toBe("path");
  });

  it("defaults SQL to Scient-managed Python, which has DuckDB, until a Python is chosen", () => {
    const sql = {
      ...inventory,
      descriptor: { ...inventory.descriptor, languageId: ComputeLanguageId.make("sql") },
      configuredExecutable: null,
    };
    const automatic = { executable: "" };
    expect(defaultComputeInstallation(sql, automatic, null)?.source).toBe("managed");
    expect(
      defaultComputeInstallation(sql, { ...automatic, executable: "/system/python" }, null)
        ?.executable,
    ).toBe("/system/python");
  });

  it("never labels an alternative as default when an explicit choice disappeared", () => {
    expect(
      defaultComputeInstallation(inventory, { executable: "/missing/python" }, null),
    ).toBeUndefined();
    expect(
      defaultComputeInstallation(
        { ...inventory, installations: inventory.installations.slice(1) },
        { executable: "" },
        status,
      ),
    ).toBeUndefined();
  });

  it("automatic excludes installed-but-unselected managed Python", () => {
    expect(
      defaultComputeInstallation(
        { ...inventory, configuredExecutable: null },
        { executable: "" },
        { ...status, selection: "existing" },
      )?.executable,
    ).toBe("/system/python");
    expect(
      defaultComputeInstallation(
        {
          ...inventory,
          configuredExecutable: null,
          installations: inventory.installations.slice(0, 1),
        },
        { executable: "" },
        { ...status, selection: "existing" },
      ),
    ).toBeUndefined();
  });

  it.each(["/system/python", ""])(
    "saves %s before releasing managed precedence",
    async (executable) => {
      const steps: string[] = [];
      await selectExistingComputeInstallation({
        executable,
        preference: { executable: "old" },
        releaseManaged: true,
        save: async (next) => {
          steps.push(`save:${next.executable}`);
          return true;
        },
        useExisting: async () => {
          steps.push("release");
        },
      });
      expect(steps).toEqual([`save:${executable}`, "release"]);
    },
  );

  it("does not release the managed installation after a failed settings save", async () => {
    const release = vi.fn();
    await expect(
      selectExistingComputeInstallation({
        executable: "/system/python",
        preference: { executable: "" },
        releaseManaged: true,
        save: async () => false,
        useExisting: release,
      }),
    ).rejects.toThrow("Settings were not saved");
    expect(release).not.toHaveBeenCalled();
  });

  it("reports a rejected managed release instead of claiming selection succeeded", async () => {
    await expect(
      selectExistingComputeInstallation({
        executable: "/system/python",
        preference: { executable: "" },
        releaseManaged: true,
        save: async () => true,
        useExisting: async () => {
          throw new Error("operation in progress");
        },
      }),
    ).rejects.toThrow("operation in progress");
  });

  it("leaves MATLAB helper selection alone when selecting an installation", async () => {
    const release = vi.fn();
    await selectExistingComputeInstallation({
      executable: "/MATLAB/bin/matlab",
      preference: { executable: "" },
      releaseManaged: false,
      save: async () => true,
      useExisting: release,
    });
    expect(release).not.toHaveBeenCalled();
  });
});

describe("current runtime summary", () => {
  it("offers one explicit update for an older selected managed toolkit", () => {
    expect(
      computeCurrentRuntimeSummary({
        language: inventory,
        preference: { executable: "" },
        managed: { ...status, updateAvailable: true },
      }),
    ).toEqual({
      kind: "update-managed",
      title: "3.12.13",
      detail: "Toolkit update available",
    });
    expect(
      computeCurrentRuntimeSummary({
        language: inventory,
        preference: { executable: "/system/python" },
        managed: { ...status, selection: "existing", updateAvailable: true },
      }).kind,
    ).toBe("ready");
  });

  it("repairs only a broken Scient-managed runtime", () => {
    const brokenManaged = {
      ...inventory,
      installations: [
        { ...inventory.installations[0]!, problem: "Managed runtime is unavailable" },
      ],
    };
    expect(
      computeCurrentRuntimeSummary({
        language: brokenManaged,
        preference: { executable: "" },
        managed: status,
      }).kind,
    ).toBe("repair-managed");
    const brokenSystem = {
      ...inventory,
      configuredExecutable: "/system/python",
      installations: [{ ...inventory.installations[1]!, problem: "System runtime is unavailable" }],
    };
    expect(
      computeCurrentRuntimeSummary({
        language: brokenSystem,
        preference: { executable: "/system/python" },
        managed: { ...status, selection: "existing" },
      }).kind,
    ).toBe("unavailable");
  });

  it("makes a failed MATLAB connection helper the current runtime truth", () => {
    const matlab = {
      ...inventory,
      descriptor: { ...inventory.descriptor, languageId: ComputeLanguageId.make("matlab") },
      configuredExecutable: "/MATLAB/bin/matlab",
      installations: [
        {
          executable: "/MATLAB/bin/matlab",
          source: "conventional" as const,
          version: "R2026a",
          problem: null,
        },
      ],
    };
    expect(
      computeCurrentRuntimeSummary({
        language: matlab,
        preference: { executable: "/MATLAB/bin/matlab" },
        managed: {
          ...status,
          selection: "managed",
          installationExecutable: "/MATLAB/bin/matlab",
          failure: {
            reason: "provision-failed",
            action: "repair",
            summary: "MATLAB connection failed",
            detail: "ENOENT: uv.lock",
          },
          failureMessage: "ENOENT: uv.lock",
        },
      }),
    ).toEqual({
      kind: "repair-connection",
      title: "MATLAB connection failed",
      detail: "ENOENT: uv.lock",
    });
  });
});

describe("what a language shows", () => {
  const language = (
    languageId: string,
    installations: ComputeLanguageRuntimeInventory["installations"],
    managedRuntime: ComputeManagedRuntimeStatus | null = null,
  ): ComputeLanguageRuntimeInventory => ({
    ...inventory,
    descriptor: {
      ...inventory.descriptor,
      languageId: ComputeLanguageId.make(languageId),
      displayName: languageId === "r" ? "R" : languageId,
    },
    configuredExecutable: null,
    managedRuntime,
    installations,
  });
  const found = {
    executable: "/usr/bin/R",
    source: "path" as const,
    version: "4.6.2",
    problem: null,
  };
  const preference = { executable: "" };

  it("offers one action, the most urgent", () => {
    const action = (item: ComputeLanguageRuntimeInventory) => {
      const managed = item.managedRuntime;
      const summary = computeCurrentRuntimeSummary({ language: item, preference, managed });
      return computeLanguagePrimaryAction(
        {
          language: item,
          summary,
          managed,
          selected: defaultComputeInstallation(item, preference, managed),
          failureRetry: null,
        },
        mSource,
      )?.label;
    };
    const absent = { ...status, installed: false };
    expect(action(language("python", [], absent))).toBe("Set up");
    expect(action(language("r", [found], absent))).toBe("Set up");
    expect(action(language("matlab", [found], absent))).toBeUndefined();
    const managed = { ...found, source: "managed" as const };
    expect(action(language("python", [managed], { ...status, updateAvailable: true }))).toBe(
      "Update",
    );
    expect(action(language("rust", [found]))).toBeUndefined();
    expect(
      action(
        language(
          "python",
          [{ executable: "/m", source: "managed" as const, version: "3.14", problem: "Damaged" }],
          status,
        ),
      ),
    ).toBe("Repair");
  });
});
