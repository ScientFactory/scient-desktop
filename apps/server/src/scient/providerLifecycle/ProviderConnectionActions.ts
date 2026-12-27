import type {
  ProviderConnectionActions,
  ProviderConnectionActionFailure,
} from "../../provider/ScientProviderInstanceSeams.ts";
import { ProviderConnectionFailureReason } from "@t3tools/contracts/providerLifecycle";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const MAX_TERMINAL_OUTPUT_LENGTH = 128 * 1024;
const MAX_AUTHORIZATION_URL_LENGTH = 8_192;
const ONE_TIME_CODE_MAX_LENGTH = 8_192;
const ANSI_ESCAPE_CHARACTER = String.fromCharCode(27);
const ANSI_BELL_CHARACTER = String.fromCharCode(7);
const ANSI_OSC_HYPERLINK = new RegExp(
  `${ANSI_ESCAPE_CHARACTER}\\]8;[^;]*;(https:\\/\\/[^${ANSI_BELL_CHARACTER}${ANSI_ESCAPE_CHARACTER}]*)` +
    `(?:${ANSI_BELL_CHARACTER}|${ANSI_ESCAPE_CHARACTER}\\\\)`,
  "gu",
);
const ANSI_OSC_SEQUENCE = new RegExp(
  `${ANSI_ESCAPE_CHARACTER}\\][^${ANSI_BELL_CHARACTER}${ANSI_ESCAPE_CHARACTER}]*(?:${ANSI_BELL_CHARACTER}|${ANSI_ESCAPE_CHARACTER}\\\\)`,
  "gu",
);
const ANSI_INCOMPLETE_OSC_SEQUENCE = new RegExp(
  `${ANSI_ESCAPE_CHARACTER}\\][^${ANSI_BELL_CHARACTER}]*(?:${ANSI_BELL_CHARACTER}|$)`,
  "gu",
);
const ANSI_ESCAPE_SEQUENCE = new RegExp(`${ANSI_ESCAPE_CHARACTER}\\[[0-?]*[ -/]*[@-~]`, "gu");
const URL_CANDIDATE = /https:\/\/[^\s<>"']+/gu;

/** C0, DEL and C1 controls. */
export function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** A pasted one-time code, trimmed; undefined when empty, too long, or holding C0 or DEL. */
export function readOneTimeCode(code: string): string | undefined {
  const normalized = code.trim();
  if (normalized.length === 0 || normalized.length > ONE_TIME_CODE_MAX_LENGTH) return undefined;
  for (let index = 0; index < normalized.length; index += 1) {
    const charCode = normalized.charCodeAt(index);
    if (charCode <= 0x1f || charCode === 0x7f) return undefined;
  }
  return normalized;
}

/** Preserve OSC 8 link targets while removing terminal presentation controls. */
export function normalizeTerminalOutput(output: string): string {
  return output
    .replace(ANSI_OSC_HYPERLINK, "$1 ")
    .replace(ANSI_OSC_SEQUENCE, "")
    .replace(ANSI_INCOMPLETE_OSC_SEQUENCE, "")
    .replace(ANSI_ESCAPE_SEQUENCE, "");
}

/**
 * Extract the first bounded HTTPS URL accepted by provider-owned policy.
 * The retained output bound matches the supervised login-process buffers.
 */
export function findTerminalAuthorizationUrl(
  output: string,
  accepts: (url: URL) => boolean,
): string | undefined {
  const retainedOutput =
    output.length > MAX_TERMINAL_OUTPUT_LENGTH ? output.slice(-MAX_TERMINAL_OUTPUT_LENGTH) : output;
  const normalized = normalizeTerminalOutput(retainedOutput);
  for (const match of normalized.matchAll(URL_CANDIDATE)) {
    const candidate = match[0]?.replace(/[),.;]+$/u, "");
    if (
      !candidate ||
      candidate.length > MAX_AUTHORIZATION_URL_LENGTH ||
      hasControlCharacter(candidate)
    ) {
      continue;
    }
    try {
      const url = new URL(candidate);
      if (url.protocol === "https:" && accepts(url)) return url.toString();
    } catch {
      // Provider-controlled terminal output may contain incomplete URLs.
    }
  }
  return undefined;
}

/** The environment an official provider sign-in needs; a provider adds its own keys. */
export const OFFICIAL_ACCOUNT_ENVIRONMENT_KEYS = [
  // Executable discovery, user-scoped credential storage, and temporary IO.
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMP",
  "TEMP",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  // Windows executable discovery and credential storage.
  "SystemRoot",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  // Locale and the host desktop/browser bridge used by the official flow.
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "BROWSER",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  // Enterprise network and trust configuration. These are connectivity
  // inputs, not provider credentials, and omitting them can make a valid
  // official login fail on managed networks.
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
] as const;

/** Select values mechanically; providers remain responsible for the complete allowlist. */
export function pickProcessEnvironment(
  environment: NodeJS.ProcessEnv,
  allowedKeys: ReadonlyArray<string>,
): NodeJS.ProcessEnv {
  const allowedKeyNames = new Set(allowedKeys.map((key) => key.toLowerCase()));
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([key, value]) => value !== undefined && allowedKeyNames.has(key.toLowerCase()),
    ),
  );
}

/** Stop active sessions before delegating credential revocation to the provider. */
export function withProviderSessionShutdown<E>(
  actions: ProviderConnectionActions,
  stopAll: Effect.Effect<void, E>,
  mapShutdownError: (cause: E) => ProviderConnectionActionFailure,
): ProviderConnectionActions {
  return {
    ...actions,
    disconnect: stopAll.pipe(Effect.mapError(mapShutdownError), Effect.andThen(actions.disconnect)),
  };
}

export class ProviderConnectionActionError extends Schema.TaggedError<ProviderConnectionActionError>()(
  "ProviderConnectionActionError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    signInMayBeRemoved: Schema.optional(Schema.Boolean),
    afterSignIn: Schema.optional(Schema.Boolean),
    failureReason: Schema.optional(ProviderConnectionFailureReason),
  },
) {}

export const isProviderConnectionActionError = Schema.is(ProviderConnectionActionError);

export const providerConnectionActionError = (
  message: string,
  cause?: unknown,
  reason?: ProviderConnectionFailureReason,
) =>
  new ProviderConnectionActionError({
    message,
    ...(cause === undefined ? {} : { cause }),
    ...(reason === undefined ? {} : { failureReason: reason }),
  });
