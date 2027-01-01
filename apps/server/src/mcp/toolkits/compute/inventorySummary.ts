import { COMPUTE_RUN_TABLE } from "@t3tools/contracts/scient/computeRunTable";
import {
  computeLanguageStatus,
  defaultComputeInstallation,
} from "@t3tools/contracts/scient/computeLanguageStatus";
import type {
  ComputeLanguageRuntimeInventory,
  ComputeRuntimeInspection,
  ComputeRuntimeInventory,
} from "@t3tools/contracts/scient-compute";

import type { ComputeToolInventory, ComputeToolLanguage, ComputeToolRuntime } from "./tools.ts";

const toRuntime = (
  executable: string,
  version: string | null,
  origin: string | null,
  problem?: string | null,
): ComputeToolRuntime => ({
  executable,
  version,
  origin,
  ...(problem ? { problem } : {}),
});

function runtimesOf(
  language: ComputeLanguageRuntimeInventory,
  inspected: ComputeRuntimeInspection["languages"][number] | undefined,
): ReadonlyArray<ComputeToolRuntime> {
  const rows = [
    ...(inspected?.runtimes ?? []).map(({ profile, verification }) =>
      toRuntime(
        profile.executable,
        profile.languageVersion === "unknown" ? null : profile.languageVersion,
        profile.origin ?? profile.source,
        verification.readiness === "ready" ? null : verification.message,
      ),
    ),
    ...language.installations.map((installation) =>
      toRuntime(
        installation.executable,
        installation.version,
        installation.origin ?? installation.source,
        installation.problem,
      ),
    ),
    ...(language.tools ?? []).map((tool) =>
      toRuntime(tool.executable, tool.version, tool.origin, tool.problem),
    ),
  ];
  const seen = new Set<string>();
  return rows.filter((row) => !seen.has(row.executable) && seen.add(row.executable));
}

function defaultRuntime(
  language: ComputeLanguageRuntimeInventory,
  inspected: ComputeRuntimeInspection["languages"][number] | undefined,
): string | null {
  const chosen = inspected?.selection?.executable;
  if (inspected?.failure || inspected?.selection) return chosen ?? null;
  const preference = { executable: language.configuredExecutable ?? "" };
  return (
    defaultComputeInstallation(language, preference, language.managedRuntime)?.executable ?? null
  );
}

function summarize(
  language: ComputeLanguageRuntimeInventory,
  inspected: ComputeRuntimeInspection["languages"][number] | undefined,
  incomplete: boolean,
): ComputeToolLanguage | null {
  const preference = { executable: language.configuredExecutable ?? "" };
  const status = computeLanguageStatus({ language, preference, incomplete });
  const runtimes = runtimesOf(language, inspected);
  const runnable = language.descriptor.capabilities.length > 0 && !status.comingSoon;
  if (runtimes.length === 0 && !runnable) return null;
  return {
    language: language.descriptor.languageId,
    name: language.descriptor.displayName,
    status: status.detail,
    use: runnable
      ? "scient_compute_run"
      : COMPUTE_RUN_TABLE.some((route) => route.languageId === language.descriptor.languageId)
        ? "scient_compute_run_file"
        : "shell",
    default: defaultRuntime(language, inspected),
    runtimes,
    ...(language.toolkits.length === 0
      ? {}
      : { toolkits: language.toolkits.map((toolkit) => toolkit.displayName) }),
  };
}

/** The facts Settings shows, compact: found or runnable languages in full, the rest by name. */
export function inventorySummary(
  inventory: ComputeRuntimeInventory,
  inspection: ComputeRuntimeInspection,
): ComputeToolInventory {
  const inspected = new Map(
    inspection.languages.map((language) => [language.descriptor.languageId, language]),
  );
  const incomplete = inventory.incomplete === true;
  const languages: ComputeToolLanguage[] = [];
  const notFound: string[] = [];
  for (const language of inventory.languages) {
    const row = summarize(language, inspected.get(language.descriptor.languageId), incomplete);
    if (row === null) notFound.push(language.descriptor.displayName);
    else languages.push(row);
  }
  return { languages, notFound, ...(incomplete ? { incomplete } : {}) };
}

/** Inspect just this checkout on demand. A failed project choice must not become a machine default. */
export function pythonInventory(
  inspection: ComputeRuntimeInspection,
  cwd: string | null,
): ComputeToolInventory {
  const python = inspection.languages.find(({ descriptor }) => descriptor.languageId === "python");
  const selected = python?.selection;
  const problem =
    python?.failure ??
    selected?.problem ??
    (selected?.executable
      ? null
      : "No Python selected. Check the project's environment or set one up.");
  const executable = problem === null ? (selected?.executable ?? null) : null;
  return {
    languages: [
      {
        language: "python",
        name: "Python",
        status: problem ?? "Selected for new sessions. Imports have not been tested.",
        use: "scient_compute_run",
        default: executable,
        runtimes: (python?.runtimes ?? []).map(({ profile, verification }) =>
          toRuntime(
            profile.executable,
            profile.languageVersion === "unknown" ? null : profile.languageVersion,
            profile.origin ?? profile.source,
            verification.readiness === "ready" ? null : verification.message,
          ),
        ),
        shell: {
          cwd,
          selection: selected?.mode ?? "unknown",
          problem,
          packages:
            cwd === null
              ? "Machine inventory only. Check the working folder before installing anything."
              : "For shell imports use this checkout's own environment. Restore from its lockfile when needed. For a matching Compute session, setup with into: environment targets only a project-owned venv. Additions into Scient are visible only in Compute. Verify the import where it failed.",
        },
      },
    ],
    notFound: [],
  };
}
