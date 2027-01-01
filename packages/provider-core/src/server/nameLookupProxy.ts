/**
 * SCIENT-OWNED: the loopback proxy that looks names up for agents while the system's lookup is
 * stuck (the server's NameLookupFallback). It enters an agent's environment after the instance's
 * own variables, so a proxy the user chose, in any spelling, always wins.
 */
const PROXY_NAMES: ReadonlySet<string> = new Set(["HTTPS_PROXY", "ALL_PROXY"]);
const isProxyName = (name: string) => PROXY_NAMES.has(name.toUpperCase());

/** The proxy's address stays known when it is off: environments built before may still carry it. */
let proxy: { readonly origin: string; readonly active: boolean } | undefined;

export const setNameLookupProxy = (next: typeof proxy): void => {
  proxy = next;
};

/** Whether an environment names a proxy that is not this one. */
export const hasOwnProxy = (env: NodeJS.ProcessEnv): boolean =>
  Object.entries(env).some(
    ([name, value]) => isProxyName(name) && Boolean(value) && value !== proxy?.origin,
  );

/**
 * Scient serves agents over loopback (Droid's key broker, OMP's extensions).
 * Agents on Bun or Node honor the proxy variables, so a proxy must never see those requests.
 */
const LOOPBACK_NO_PROXY = ["127.0.0.1", "localhost", "::1"] as const;

const noProxyEntries = (value: string | undefined): ReadonlyArray<string> =>
  (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

/**
 * Both spellings end up with the same list: every entry either spelling had,
 * then loopback. Tools disagree on which spelling wins (Bun reads the
 * lowercase one first), so neither may lose the user's exclusions. On Windows
 * the names are one case-insensitive variable.
 */
export const exemptLoopbackFromProxy = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): void => {
  const keys =
    platform === "win32"
      ? Object.keys(env).filter((key) => key.toUpperCase() === "NO_PROXY")
      : ["NO_PROXY", "no_proxy"].filter((key) => env[key] !== undefined);
  const entries: Array<string> = [];
  for (const key of keys)
    for (const entry of noProxyEntries(env[key])) if (!entries.includes(entry)) entries.push(entry);
  for (const host of LOOPBACK_NO_PROXY) if (!entries.includes(host)) entries.push(host);
  const value = entries.join(",");
  if (platform === "win32") {
    for (const key of keys) delete env[key];
    env[keys[0] ?? "NO_PROXY"] = value;
    return;
  }
  env.NO_PROXY = value;
  env.no_proxy = value;
};

/**
 * `env`, an agent's finished environment, with the lookup proxy when it is on and nothing else
 * names one. `configured` are the instance's variables: one without a readable value still counts.
 */
export const withNameLookupProxy = (
  env: NodeJS.ProcessEnv,
  configured: ReadonlyArray<{ readonly name: string }> | undefined,
): NodeJS.ProcessEnv => {
  if (proxy === undefined) return env;
  const next = { ...env };
  for (const name of Object.keys(next)) {
    if (isProxyName(name) && next[name] === proxy.origin) delete next[name];
  }
  if (!proxy.active || hasOwnProxy(next) || configured?.some(({ name }) => isProxyName(name))) {
    return next;
  }
  next.HTTPS_PROXY = proxy.origin;
  next.https_proxy = proxy.origin;
  // Agents on Node read the variables above only when asked to.
  next.NODE_USE_ENV_PROXY ??= "1";
  // The proxy runs only on macOS, where names are case-sensitive.
  exemptLoopbackFromProxy(next, "darwin");
  return next;
};
