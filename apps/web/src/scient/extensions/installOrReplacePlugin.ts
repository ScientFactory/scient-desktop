import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";

import { commandFailureSameName } from "./ExtensionsFeedback";

/**
 * Installs a plugin. When a different one with its name is installed, asks whether to replace that,
 * and answers `null` if the person keeps it.
 */
export async function installOrReplacePlugin<A>(
  install: (replace?: string) => Promise<AtomCommandResult<A, unknown>>,
  confirmReplace: (installedName: string) => Promise<boolean>,
): Promise<AtomCommandResult<A, unknown> | null> {
  const result = await install();
  const installed = commandFailureSameName(result);
  if (installed === null) return result;
  return (await confirmReplace(installed.displayName)) ? install(installed.revision) : null;
}
