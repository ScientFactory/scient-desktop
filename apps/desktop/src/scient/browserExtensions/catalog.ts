/**
 * The extensions Scient offers, each pinned to one checked package. A new version is a new pin; an
 * entry marked `withdrawn` stops loading and can only be removed.
 *
 * How a package is checked, updated and withdrawn: docs/internals/browser-extensions.md.
 */
export interface CatalogExtension {
  /** The Chrome Web Store id, which `key` gives the unpacked package. */
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly publisher: string;
  readonly license: string;
  readonly homepage: string;
  readonly package: { readonly url: string; readonly bytes: number; readonly sha256: string };
  readonly key: string;
  /** What the manifest may ask for; a package asking for anything else is refused. */
  readonly permissions: ReadonlyArray<string>;
  readonly optionalPermissions: ReadonlyArray<string>;
  readonly hosts: ReadonlyArray<string>;
  readonly withdrawn?: boolean;
}

export const DARK_READER: CatalogExtension = {
  id: "eimadpbcbfnmbkopoojfekhnkhdbieeh",
  name: "Dark Reader",
  version: "4.9.138",
  publisher: "Dark Reader Ltd.",
  license: "MIT",
  homepage: "https://github.com/darkreader/darkreader",
  package: {
    url: "https://github.com/darkreader/darkreader/releases/download/v4.9.138/darkreader-chrome-mv3.zip",
    bytes: 858_868,
    sha256: "78670b6509aa75776e21d85d9587cb8e9c77450df98dc17d46f05e4c2ed1ab19",
  },
  key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqBY2tfTtJYiVMirbII2r3WofqCDaxS2zwPddSsgxUWKRm/MW/ymL2ZaP24MmwnegGIoxHkBVyi4cps4/q76c98ViyijoQvdJjAv3ZtUOwbWlYnZ5pU6gPCeZrScHxoTJdxxJJ30DZpMc6qsc3yJVQJlABG2FQFPrhPEGFLP9sCq/M7pY1xH++KsG+jYLB6cU3ItvZ4zntUXRwG2ZBx+XZelsd6FdkVXbDXj/47TNk2Qq8PAqyiK45GgQ+KJjuISAo89ip1xI4tONLCjSHPinD3nz6HiMikQzwn4L8SsB4Wy7rBhMhPRGIWbwHed+L+W3LXhB05Lhwk0YxuOb7QNWRQIDAQAB",
  permissions: ["alarms", "fontSettings", "scripting", "storage"],
  optionalPermissions: ["contextMenus"],
  hosts: ["*://*/*"],
};

export const EXTENSION_CATALOG: ReadonlyArray<CatalogExtension> = [DARK_READER];
