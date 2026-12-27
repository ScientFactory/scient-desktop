import { openCrx, type OpenedCrx } from "./crx.ts";

/** The Chrome Web Store's own update service, as Chrome asks it. */
const UPDATES = "https://clients2.google.com/service/update2/crx";
const PACKAGE_HOSTS = /^https:\/\/[a-z0-9.-]+\.(?:google|googleusercontent|gvt1)\.com\//;
const ID = /^[a-p]{32}$/;
/** Larger than any extension people use; a store package can be tens of megabytes. */
const MAX_PACKAGE_BYTES = 200 * 1024 * 1024;

export const isExtensionId = (value: string) => ID.test(value);

export interface StoreVersion {
  readonly version: string;
  readonly url: string;
}
export type Download = (url: string) => Promise<Response>;

/** `1.10` is newer than `1.9`: versions are up to four numbers. */
export function compareVersions(left: string, right: string) {
  const parts = (version: string) =>
    version.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [parts(left), parts(right)];
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/** What the store now offers for each id; an id it doesn't know, or won't give this browser, is left out. */
export async function storeVersions(
  ids: ReadonlyArray<string>,
  chromeVersion: string,
  download: Download,
): Promise<ReadonlyMap<string, StoreVersion>> {
  const found = new Map<string, StoreVersion>();
  const asked = ids.filter(isExtensionId);
  if (asked.length === 0) return found;
  const query = new URLSearchParams({
    response: "updatecheck",
    acceptformat: "crx3",
    prodversion: chromeVersion,
  });
  for (const id of asked) query.append("x", `id=${id}&uc`);
  const response = await download(`${UPDATES}?${query}`);
  if (!response.ok) throw new Error(`The Chrome Web Store answered ${response.status}`);
  const answer = await response.text();
  // One `<app>` per id asked; an unknown one closes itself, so each is read up to the next.
  for (const app of answer.split(/<app\b/).slice(1)) {
    const id = /^[^>]*\sappid="([a-p]{32})"/.exec(app)?.[1] ?? "";
    const attribute = (name: string) =>
      new RegExp(`<updatecheck\\b[^>]*\\s${name}="([^"]*)"`)
        .exec(app)?.[1]
        ?.replaceAll("&amp;", "&");
    const version = attribute("version");
    const url = attribute("codebase");
    if (!asked.includes(id) || !version || !url || !PACKAGE_HOSTS.test(url)) continue;
    found.set(id, { version, url });
  }
  return found;
}

/** Downloads one version's package and checks that it is the extension asked for. */
export async function storePackage(
  id: string,
  { url }: StoreVersion,
  download: Download,
): Promise<OpenedCrx> {
  const response = await download(url);
  if (!response.ok) throw new Error(`The package answered ${response.status}`);
  if (Number(response.headers.get("content-length") ?? 0) > MAX_PACKAGE_BYTES)
    throw new Error("The package is too large");
  const opened = openCrx(Buffer.from(await response.arrayBuffer()));
  if (opened.id !== id) throw new Error("The package is another extension's");
  return opened;
}
