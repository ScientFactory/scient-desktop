import { missingPythonModule, pythonDistributionFor } from "@t3tools/shared/pythonPackages";

import type { ComputeToolMissingPackage } from "./tools.ts";

/** The last missing top-level module a Python traceback names, as text output prints it. */
export function missingModuleInText(text: string): string | null {
  const matches = [
    ...text.matchAll(/ModuleNotFoundError: (No module named '[A-Za-z_][A-Za-z_0-9.]*')/gu),
  ];
  const last = matches.at(-1)?.[1];
  return last === undefined ? null : missingPythonModule(last);
}

/**
 * What a run needs to tell an agent about a missing module: which Python lacked it, the package
 * pip installs for it when Scient knows the name, and the one call that adds it for that Python.
 */
export function missingPackage(input: {
  readonly module: string;
  readonly python: string;
  readonly session: string | null;
}): ComputeToolMissingPackage {
  const known = pythonDistributionFor(input.module);
  const call = `scient_compute_setup with package "${known ?? "<the name pip installs>"}"${
    input.session === null ? "" : ` and session "${input.session}"`
  }`;
  return {
    module: input.module,
    package: known,
    python: input.python,
    fix:
      known === null
        ? `If ${input.module} is not a module of this project, call ${call}. The package name can differ from the import name.`
        : `Call ${call}, then run the code again.`,
  };
}
