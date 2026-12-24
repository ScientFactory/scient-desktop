/**
 * Scient: the Cursor SDK has no file sandbox on Windows, so a mode that needs one cannot start.
 * Kept apart from the adapter, which the driver loads only on first use.
 */
import type { ProviderRuntimeModeLimit } from "@t3tools/contracts/server";

const WINDOWS_MODE_LIMITS: ReadonlyArray<ProviderRuntimeModeLimit> = [
  { mode: "auto-accept-edits", reason: "platform-sandbox" },
];

/** The modes this platform cannot start. They stay listed with the reason, never replaced. */
export const cursorRuntimeModeLimits = (
  platform: NodeJS.Platform,
): ReadonlyArray<ProviderRuntimeModeLimit> => (platform === "win32" ? WINDOWS_MODE_LIMITS : []);
