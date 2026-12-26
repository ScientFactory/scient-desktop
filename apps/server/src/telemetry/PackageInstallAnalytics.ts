import type { PackageInstallFailure } from "./FailureAttribution.ts";

/** Which step of adding a package failed: checking the request, the Python, or the installer. */
export type PackageInstallStep =
  | "validate"
  | "identify"
  | "inspect"
  | "resolve"
  | "download"
  | "publish";

export interface PackageInstallFacts {
  readonly failure?: PackageInstallFailure;
  readonly step?: PackageInstallStep;
  /** The package was being added for Scient-managed Python. */
  readonly managed?: boolean;
}

const marked = new WeakMap<object, PackageInstallFacts>();

/**
 * Marks an install error with its closed failure and step where the install path still knows
 * them, so the observer never reads the error's message. The error itself is unchanged.
 */
export function markPackageInstallFailure<E extends object>(
  error: E,
  failure: PackageInstallFailure | undefined,
  step: PackageInstallStep,
): E {
  marked.set(error, { ...(failure === undefined ? {} : { failure }), step });
  return error;
}

/** Adds whose Python the package was for, which only the session knows. */
export function markPackageInstallRuntime<E extends object>(error: E, managed: boolean): E {
  marked.set(error, { ...packageInstallFacts(error), managed });
  return error;
}

/** The facts the nearest marked error among an error and its causes carries. */
export function packageInstallFacts(error: unknown): PackageInstallFacts {
  let current = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth += 1) {
    const facts = marked.get(current);
    if (facts !== undefined) return facts;
    current = (current as { readonly cause?: unknown }).cause;
  }
  return {};
}

/**
 * uv reports a failed download or lookup only in its own diagnostic text, with no exit code that
 * says why. These are uv's and the operating system's fixed phrases for an unreachable network;
 * only the closed result is kept.
 */
const NETWORK_FAILURE =
  /dns error|failed to lookup address|error sending request|tcp connect error|connection (?:refused|reset|timed out)|operation timed out|network is unreachable|no route to host|could not connect|certificate verify failed|invalid peer certificate/iu;

/** Whether an installer's own diagnostic says the package index could not be reached. */
export const isInstallerNetworkFailure = (detail: string) => NETWORK_FAILURE.test(detail);

/** The failure of an installer step from its process failure. */
export function installerStepFailure(
  step: "inspect" | "resolve" | "download",
  detail: string,
): PackageInstallFailure {
  if (step !== "inspect" && isInstallerNetworkFailure(detail)) return "network";
  switch (step) {
    // The session's own Python could not list what it has installed.
    case "inspect":
      return "runtime-changed";
    case "resolve":
      return "package-resolution";
    case "download":
      return "package-download";
  }
}
