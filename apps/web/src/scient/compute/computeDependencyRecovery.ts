import type {
  ComputeExecutionRecord,
  ComputeOutput,
  ComputeRuntimeInspection,
  ComputeSessionRecord,
} from "@t3tools/contracts/scient-compute";
import { PYTHON_IMPORT_DISTRIBUTIONS } from "@t3tools/shared/pythonPackages";

/** A conservative hint, not a diagnosis or proof that switching will fix a run. */
export function computeDependencyRecovery(input: {
  readonly diagnostic: Pick<
    Extract<ComputeOutput, { _tag: "diagnostic" }>["diagnostic"],
    "errorName" | "message"
  >;
  readonly session: Pick<ComputeSessionRecord, "languageId" | "runtime">;
  readonly inspection: ComputeRuntimeInspection | null;
}): {
  readonly moduleName: string;
  readonly distribution: string;
  readonly managedHasPackage: boolean;
} | null {
  if (input.session.languageId !== "python" || input.diagnostic.errorName !== "ModuleNotFoundError")
    return null;
  // Accept only the canonical whole top-level-module message. Missing
  // submodules, project imports and arbitrary custom exception prose do not
  // establish that a different scientific environment would help.
  const match = /^No module named '([A-Za-z_][A-Za-z_0-9]*)'$/.exec(input.diagnostic.message);
  const moduleName = match?.[1];
  if (moduleName === undefined || match?.[0] !== input.diagnostic.message) return null;
  const distribution = PYTHON_IMPORT_DISTRIBUTIONS.get(moduleName);
  if (distribution === undefined) return null;

  return {
    moduleName,
    distribution,
    managedHasPackage: managedDependencyRuntime({ ...input, moduleName }) !== null,
  };
}

/** A package-qualified alternative; selection still requires fresh verification. */
export function managedDependencyRuntime(input: {
  readonly moduleName: string;
  readonly session: Pick<ComputeSessionRecord, "languageId" | "runtime">;
  readonly inspection: ComputeRuntimeInspection | null;
}): NonNullable<ComputeSessionRecord["runtime"]> | null {
  const distribution = PYTHON_IMPORT_DISTRIBUTIONS.get(input.moduleName);
  if (input.session.languageId !== "python" || distribution === undefined) return null;
  const language = input.inspection?.languages.find(
    (entry) => entry.descriptor.languageId === "python",
  );
  const status = language?.managedRuntime;
  const catalogued = language?.toolkits.some((toolkit) =>
    toolkit.packageRequirements.some((requirement) => requirement.name === distribution),
  );
  if (!(
    input.session.runtime !== null &&
    input.session.runtime.source !== "managed" &&
    language !== undefined &&
    catalogued &&
    status?.installed &&
    status.operation === null &&
    !status.failure &&
    !status.failureMessage &&
    !status.toolkitChanges?.some((change) => change.state !== "failed")
  ))
    return null;
  return (
    language.runtimes.find(
      (candidate) =>
        candidate.profile.source === "managed" &&
        candidate.profile.executable !== input.session.runtime?.executable &&
        candidate.verification.profile.executable === candidate.profile.executable &&
        candidate.verification.readiness === "ready" &&
        candidate.verification.packages.some(
          (pkg) => pkg.name === distribution && Boolean(pkg.version),
        ),
    )?.profile ?? null
  );
}

/** A later run of the same code in the same session succeeded, so this failure is dealt with. */
export function fixedByLaterRun(
  run: {
    readonly session: Pick<ComputeSessionRecord, "sessionId">;
    readonly execution: ComputeExecutionRecord;
  },
  runs: ReadonlyArray<{
    readonly session: Pick<ComputeSessionRecord, "sessionId">;
    readonly execution: ComputeExecutionRecord;
  }>,
): boolean {
  return runs.some(
    (other) =>
      other.session.sessionId === run.session.sessionId &&
      other.execution.request.code === run.execution.request.code &&
      other.execution.request.submittedAt > run.execution.request.submittedAt &&
      other.execution.result?.status === "succeeded",
  );
}
