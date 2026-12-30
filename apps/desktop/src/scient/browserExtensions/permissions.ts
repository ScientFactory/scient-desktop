type Manifest = Record<string, unknown>;

/** A host pattern: its scheme, its host, and the port when it names one. Its path means nothing. */
const PATTERN = /^(\*|[a-z-]+):\/\/([^/]*?)(?::(\d+|\*))?\/.*$/;
/** What `<all_urls>` takes in. */
const ALL_URLS = ["http", "https", "ws", "wss", "file", "ftp"];
const PORTS: Readonly<Record<string, string>> = {
  http: "80",
  ws: "80",
  https: "443",
  wss: "443",
  ftp: "21",
};

const coversScheme = (wide: string, scheme: string) =>
  wide === scheme || (wide === "*" && /^https?$/.test(scheme));
const coversHost = (wide: string, host: string) =>
  wide === "*" ||
  wide === host ||
  (wide.startsWith("*.") && (host === wide.slice(2) || host.endsWith(wide.slice(1))));
/** A pattern without a port takes every port. */
const coversPort = (wide: string | undefined, port: string | undefined) =>
  wide === undefined || wide === "*" || wide === port;

/** Whether the host pattern `wide` takes in every address of `narrow`. */
function coversPattern(wide: string, narrow: string): boolean {
  if (wide === narrow) return true;
  const [a, b] = [PATTERN.exec(wide), PATTERN.exec(narrow)];
  if (wide === "<all_urls>") return !!b && (b[1] === "*" || ALL_URLS.includes(b[1] ?? ""));
  if (!a || !b) return false;
  const [, wideScheme = "", wideHost = "", widePort] = a;
  const [, scheme = "", host = "", port] = b;
  return (
    coversScheme(wideScheme, scheme) && coversHost(wideHost, host) && coversPort(widePort, port)
  );
}

/** Whether the host pattern takes in this address, whatever its path: as Chrome reads them. */
function coversAddress(pattern: string, address: URL): boolean {
  const scheme = address.protocol.slice(0, -1);
  if (pattern === "<all_urls>") return ALL_URLS.includes(scheme);
  const [, wideScheme = "", wideHost = "", widePort] = PATTERN.exec(pattern) ?? [];
  const port = address.port || PORTS[scheme];
  return (
    coversScheme(wideScheme, scheme) &&
    coversHost(wideHost, address.hostname) &&
    coversPort(widePort, port)
  );
}

/** What Scient's page script is called in a package: `installPackage` picks a name not taken. */
const PAGE_SCRIPT_NAME = /^(scient-)+page\.js$/;

const list = (manifest: Manifest, key: string) => {
  const value = manifest[key];
  return Array.isArray(value)
    ? value.filter((each): each is string => typeof each === "string")
    : [];
};
/**
 * What the manifest names, as needed or as optional: Electron gives an extension both from the
 * moment it loads. Chrome would ask the person for the optional ones; adding the extension is that
 * answer here, but not for desktop apps, which Scient doesn't connect: Bitwarden talks to its own as
 * soon as it may.
 */
export const permissionsOf = (manifest: Manifest) => [
  ...list(manifest, "permissions"),
  ...list(manifest, "optional_permissions").filter((name) => name !== "nativeMessaging"),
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

/** The sites its own scripts run on; an entry with nothing but Scient's page script is not its own. */
const scriptedHostsOf = (manifest: Manifest) =>
  (Array.isArray(manifest.content_scripts) ? (manifest.content_scripts as Manifest[]) : [])
    .filter((entry) => {
      const js = list(entry, "js");
      return js.length !== 1 || !PAGE_SCRIPT_NAME.test(js[0]!);
    })
    .flatMap((entry) => list(entry, "matches"));

/**
 * What it has, as `chrome.permissions.getAll` answers. Chrome names the sites its scripts run on
 * too, and LibKey Nomad asks for access it has when they are missing.
 */
export const grantsOf = (manifest: Manifest) => ({
  permissions: permissionsOf(manifest),
  origins: [...new Set([...hostsOf(manifest), ...scriptedHostsOf(manifest)])],
});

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
