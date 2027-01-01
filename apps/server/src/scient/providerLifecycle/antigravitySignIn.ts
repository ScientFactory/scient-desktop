import { compareSemverVersions } from "@t3tools/shared/semver";
import type { InitializeResponse } from "effect-acp/compat";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

export const signInLimits = {
  preparation: 300_000,
  link: 300_000,
  code: 600_000,
  callback: 300_000,
  exchange: 90_000,
  session: 300_000,
} as const;
export type SignInStage = keyof typeof signInLimits;

export const signInMessages = {
  configuration:
    "Antigravity's configuration does not allow Google sign-in. A custom gateway (AGY_LLM_GATEWAY_URL) is a common cause.",
  unsupported:
    "This Antigravity version doesn’t support Google sign-in with a code. Update Antigravity or choose the Scient-managed installation in Settings → Providers.",
  proxy:
    "Antigravity could not connect through the proxy. Check the proxy settings on the computer running Antigravity.",
  certificate:
    "Antigravity could not verify the connection certificate. Check the computer clock and trusted certificates.",
  dns: "Antigravity could not find the Google server. Check DNS or VPN settings on the computer running Antigravity.",
  offline:
    "Antigravity lost its connection to Google. Check the network on the computer running Antigravity.",
  denied: "Google sign-in was not approved. Try again with an eligible Google account.",
  expired: "Google sign-in expired. Start sign-in again.",
  invalid: "Google rejected the code or it expired. Start again and use the new code.",
  busy: "Another Antigravity session is running. Close the terminal session and try again.",
  delivery: "Antigravity stopped before it could read the code. Start sign-in again.",
  exchange:
    "Antigravity could not confirm the code. Check for a saved sign-in before starting again.",
  session:
    "Sign-in was saved. Antigravity could not start a session. Retry setup with the saved account.",
  link: "Antigravity could not prepare the Google link. Check your connection or try the Scient-managed installation.",
} as const;
export type SignInProblem = keyof typeof signInMessages;

const patterns: ReadonlyArray<readonly [SignInProblem, RegExp]> = [
  ["configuration", /sign-in isn't available in this configuration/iu],
  [
    "unsupported",
    /(?:unknown|unrecognized|unsupported|undefined) (?:flag|option|argument)[:= ]+['"]?--?login(?![\w-])|flags? provided but not defined: -{1,2}login(?![\w-])/iu,
  ],
  [
    "invalid",
    /invalid_grant|invalid[_ ](?:authorization |auth )?code|code (?:has )?expired|code was already redeemed/iu,
  ],
  [
    "denied",
    /access_denied|denied access|access (?:was )?denied by (?:the )?user|google sign-in was cancel(?:l)?ed|org_internal/iu,
  ],
  ["expired", /login timed out|sign-in (?:has )?(?:expired|timed out)/iu],
  [
    "busy",
    /another (?:agy|antigravity).*running|(?:active|running) terminal session|terminal session is (?:already )?running/iu,
  ],
  [
    "proxy",
    /proxyconnect|proxy authentication|(?<!network or )proxy (?:error|connect|refused)|HTTP 407/iu,
  ],
  [
    "certificate",
    /x509:|certificate (?:verify|signed|has expired|is not)|tls: failed to verify|TLS certificate error|unable to get local issuer/iu,
  ],
  [
    "dns",
    /no such host|ENOTFOUND|EAI_AGAIN|name resolution|getaddrinfo failed|could not resolve host|WSAHOST_NOT_FOUND/iu,
  ],
  [
    "offline",
    /ECONNRESET|ECONNABORTED|ENETUNREACH|ETIMEDOUT|ECONNREFUSED|network is unreachable|connection (?:timed out|reset|refused)|i\/o timeout|context deadline exceeded|TLS handshake timeout|network (?:or proxy )?error|no route to host|operation timed out|(?:^|\s)EOF\b|connectex:|wsarecv:|wsasend:|actively refused|forcibly closed|connection was aborted|WSAECONNRESET|WSAECONNABORTED/iu,
  ],
];

/** Reduce process output immediately. Never keep a CLI line, URL or user response. */
export function signInProblem(text: string, previous?: SignInProblem): SignInProblem | undefined {
  const bounded = text.slice(-4096);
  // Prefer a specific cause over a generic network warning on either output stream.
  return patterns.find(([kind, pattern]) => kind === previous || pattern.test(bounded))?.[0];
}

export function knownSignInProblem(detail: string): SignInProblem | undefined {
  return (Object.keys(signInMessages) as SignInProblem[]).find(
    (key) => signInMessages[key] === detail,
  );
}

export const SESSION_STARTING = "Starting Antigravity with the saved account.";
export const ReportSavedSignIn = Context.Reference<Effect.Effect<void>>(
  "scient/ReportSavedSignIn",
  { defaultValue: () => Effect.void },
);

/** A previous sign-in would silently skip the page. Keep all operations for
 * this dev app, including session checks and sign-out, on the same test profile.
 */
export const usesBrowserTestProfile = (platform: NodeJS.Platform, host: NodeJS.ProcessEnv) =>
  (platform === "darwin" || platform === "win32") &&
  host.SCIENT_DEV_ANTIGRAVITY_BROWSER === "1" &&
  host.SCIENT_DEV_FRESH_USER === "1" &&
  host.SCIENT_LOCAL_DEV_APP_MANAGED === "1" &&
  host.SCIENT_NEXT_DEVELOPMENT_STATE === "true" &&
  host.SCIENT_DEV_IDENTITY === "off";

/** Earlier builds need the SSH marker for profile storage. Stay on the
 * verified CLI major until its storage contract can be checked again. */
export function canProbeAntigravityBrowser(
  platform: NodeJS.Platform,
  version: string | null,
): boolean {
  return (
    (platform === "darwin" || platform === "win32") &&
    version !== null &&
    /^1\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/u.test(version) &&
    compareSemverVersions(version, platform === "darwin" ? "1.6.4" : "1.6.5") >= 0
  );
}

/** Check the process we will actually authenticate. A launcher can switch
 * binaries after discovery. Terminal and env-var methods need different UIs. */
export function supportsAntigravityBrowser(
  info: InitializeResponse,
  version: string | null,
): boolean {
  return (
    version !== null &&
    info.agentInfo?.name === "Antigravity ACP Server" &&
    info.agentInfo.version === version &&
    (info.protocolVersion === 1 || info.protocolVersion === 2) &&
    info.authMethods?.some(
      (method) =>
        method.id === "oauth-personal" && (method.type === undefined || method.type === "agent"),
    ) === true
  );
}

export function canOpenAntigravityBrowser(
  platform: NodeJS.Platform,
  host: NodeJS.ProcessEnv,
  environment: NodeJS.ProcessEnv,
  version: string | null,
): boolean {
  return (
    ((host.SCIENT_DESKTOP_ANTIGRAVITY_BROWSER === "1" &&
      host.SCIENT_NEXT_DEVELOPMENT_STATE !== "true") ||
      usesBrowserTestProfile(platform, host)) &&
    canProbeAntigravityBrowser(platform, version) &&
    ![host, environment].some((env) =>
      Object.keys(env).some((key) => /^SSH_(CONNECTION|CLIENT|TTY)$/iu.test(key) && env[key]),
    )
  );
}

/** Scoped to the explicit start request. Background probes and sessions never opt in. */
export const AntigravityBrowserRequested = Context.Reference<boolean>(
  "scient/AntigravityBrowserRequested",
  { defaultValue: () => false },
);

export const SignInAttempt = Context.Reference<string | undefined>(
  "scient/AntigravitySignInAttempt",
  { defaultValue: () => undefined },
);

/** A phase change replaces the timer, even when the next allowance is shorter. */
export function watchSignInDeadline<E>(
  deadline: SubscriptionRef.SubscriptionRef<number>,
  fail: () => E,
) {
  return SubscriptionRef.changes(deadline).pipe(
    Stream.switchMap((at) =>
      Stream.fromEffect(
        Effect.gen(function* () {
          const remaining = at - (yield* Clock.currentTimeMillis);
          if (remaining > 0) yield* Effect.sleep(remaining);
          if ((yield* SubscriptionRef.get(deadline)) === at) return yield* Effect.fail(fail());
        }),
      ),
    ),
    Stream.runDrain,
  );
}
