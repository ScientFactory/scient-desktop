type Manifest = Record<string, unknown>;

const PATTERN = /^(\*|[a-z-]+):\/\/([^/]*)(\/.*)$/;
/** What `<all_urls>` takes in. */
const ALL_URLS = ["http", "https", "ws", "wss", "file", "ftp"];

const coversScheme = (wide: string, scheme: string) =>
  wide === scheme || (wide === "*" && /^https?$/.test(scheme));
const coversHost = (wide: string, host: string) =>
  wide === "*" ||
  wide === host ||
  (wide.startsWith("*.") && (host === wide.slice(2) || host.endsWith(wide.slice(1))));

/** Whether `text` is `glob`, where each `*` stands for any run of characters. */
function matchesGlob(glob: string, text: string): boolean {
  let [at, from, star, kept] = [0, 0, -1, 0];
  while (from < text.length) {
    if (glob[at] === "*") {
      star = at++;
      kept = from;
    } else if (at < glob.length && glob[at] === text[from]) {
      at++;
      from++;
    } else if (star >= 0) {
      at = star + 1;
      from = ++kept;
    } else return false;
  }
  while (glob[at] === "*") at++;
  return at === glob.length;
}

/** Whether the match pattern `wide` takes in every address of `narrow`. */
function coversPattern(wide: string, narrow: string): boolean {
  if (wide === "<all_urls>" || wide === narrow) return true;
  const [a, b] = [PATTERN.exec(wide), PATTERN.exec(narrow)];
  if (!a || !b) return false;
  const [, wideScheme = "", wideHost = "", widePath] = a;
  const [, scheme = "", host = "", path] = b;
  return (
    coversScheme(wideScheme, scheme) &&
    coversHost(wideHost, host) &&
    (widePath === "/*" || widePath === path)
  );
}

/** Whether the match pattern takes in this address. */
function coversAddress(pattern: string, address: URL): boolean {
  const scheme = address.protocol.slice(0, -1);
  if (pattern === "<all_urls>") return ALL_URLS.includes(scheme);
  const [, wideScheme = "", wideHost = "", widePath = ""] = PATTERN.exec(pattern) ?? [];
  return (
    coversScheme(wideScheme, scheme) &&
    coversHost(wideHost, address.hostname) &&
    matchesGlob(widePath, address.pathname + address.search)
  );
}

const list = (manifest: Manifest, key: string) => {
  const value = manifest[key];
  return Array.isArray(value)
    ? value.filter((each): each is string => typeof each === "string")
    : [];
};
/**
 * What the manifest names, as needed or as optional: Electron gives an extension both from the
 * moment it loads. Chrome would ask the person for the optional ones; adding the extension is that
 * answer here.
 */
export const permissionsOf = (manifest: Manifest) => [
  ...list(manifest, "permissions"),
  ...list(manifest, "optional_permissions"),
];
const hostsOf = (manifest: Manifest) => [
  ...list(manifest, "host_permissions"),
  ...list(manifest, "optional_host_permissions"),
];

/** Whether the extension has this site: one of its manifest's host patterns takes the address in. */
export function reaches(manifest: Manifest, address: string): boolean {
  const url = URL.parse(address);
  return url !== null && hostsOf(manifest).some((host) => coversAddress(host, url));
}

/** Whether an extension may have what it asks for while running: only what its manifest names. */
export function mayHave(
  manifest: Manifest,
  request: {
    readonly permissions?: ReadonlyArray<string>;
    readonly origins?: ReadonlyArray<string>;
  },
): boolean {
  const permissions = permissionsOf(manifest);
  const hosts = hostsOf(manifest);
  return (
    (request.permissions ?? []).every((permission) => permissions.includes(permission)) &&
    (request.origins ?? []).every((origin) => hosts.some((host) => coversPattern(host, origin)))
  );
}
