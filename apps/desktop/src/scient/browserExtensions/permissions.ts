/** Whether the match pattern `wide` takes in every address of `narrow`. */
export function coversPattern(wide: string, narrow: string): boolean {
  if (wide === "<all_urls>" || wide === narrow) return true;
  const parts = (pattern: string) => /^(\*|[a-z-]+):\/\/([^/]*)(\/.*)$/.exec(pattern);
  const [a, b] = [parts(wide), parts(narrow)];
  if (!a || !b) return false;
  const [, wideScheme = "", wideHost = "", widePath] = a;
  const [, scheme = "", host = "", path] = b;
  return (
    (wideScheme === scheme || (wideScheme === "*" && /^https?$/.test(scheme))) &&
    (wideHost === "*" ||
      wideHost === host ||
      (wideHost.startsWith("*.") &&
        (host === wideHost.slice(2) || host.endsWith(wideHost.slice(1))))) &&
    (widePath === "/*" || widePath === path)
  );
}

/**
 * Whether an extension may have what it asks for while running: only what its manifest names, as
 * needed or as optional. Chrome would ask the person; adding the extension is that answer here.
 */
export function mayHave(
  manifest: Record<string, unknown>,
  request: {
    readonly permissions?: ReadonlyArray<string>;
    readonly origins?: ReadonlyArray<string>;
  },
): boolean {
  const list = (key: string) => {
    const value = manifest[key];
    return Array.isArray(value)
      ? value.filter((each): each is string => typeof each === "string")
      : [];
  };
  const permissions = [...list("permissions"), ...list("optional_permissions")];
  const hosts = [...list("host_permissions"), ...list("optional_host_permissions")];
  return (
    (request.permissions ?? []).every((permission) => permissions.includes(permission)) &&
    (request.origins ?? []).every((origin) => hosts.some((host) => coversPattern(host, origin)))
  );
}
