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

/** The facts an install error was marked with, following its `cause` once. */
export function packageInstallFacts(error: unknown): PackageInstallFacts {
  if (typeof error !== "object" || error === null) return {};
  const own = marked.get(error);
  if (own !== undefined) return own;
  const cause = (error as { readonly cause?: unknown }).cause;
  return typeof cause === "object" && cause !== null ? (marked.get(cause) ?? {}) : {};
}

/**
 * uv reports a failed download or lookup only in its own diagnostic text, with no exit code that
 * says why. These are uv's and the operating system's fixed phrases for an unreachable network;
 * only the closed result is kept.
 */
const NETWORK_FAILURE =
  /dns error|failed to lookup address|error sending request|tcp connect error|connection (?:refused|reset|timed out)|operation timed out|network is unreachable|no route to host|could not connect|certificate verify failed|invalid peer certificate/iu;

/** The failure of an installer step from its process failure. */
export function installerStepFailure(
  step: "inspect" | "resolve" | "download",
  detail: string,
): PackageInstallFailure {
  if (step !== "inspect" && NETWORK_FAILURE.test(detail)) return "network";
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
