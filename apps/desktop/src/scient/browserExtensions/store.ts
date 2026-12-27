import { openCrx, type OpenedCrx } from "./crx.ts";

/** The Chrome Web Store's own update service, as Chrome asks it. */
const UPDATES = "https://clients2.google.com/service/update2/crx";
const GOOGLE_HOSTS = /^https:\/\/[a-z0-9.-]+\.(?:google|googleusercontent|gvt1)\.com\//;
const ID = /^[a-p]{32}$/;
/** Larger than any extension people use; a store package can be tens of megabytes. */
const MAX_PACKAGE_BYTES = 200 * 1024 * 1024;
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

export const isExtensionId = (value: string) => ID.test(value);

export interface StoreVersion {
  readonly version: string;
  readonly url: string;
}
/** Asks an address. Before it goes on to another the server names, `follows` is asked about that one. */
export type Download = (
  url: string,
  follows: (url: string) => boolean,
) => Promise<{
  readonly status: number;
  readonly body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
}>;

/**
 * What a Google address answered, sent on only to other Google addresses, up to `limit` bytes. The
 * length is counted as it arrives: a server need not say it first.
 */
async function fetched(url: string, download: Download, limit: number): Promise<Buffer> {
  const { status, body } = await download(url, (to) => GOOGLE_HOSTS.test(to));
  if (status < 200 || status > 299) throw new Error(`The Chrome Web Store answered ${status}`);
  const parts: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early ends the download.
  for await (const part of body) {
    size += part.byteLength;
    if (size > limit) throw new Error("The package is too large");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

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
  const answer = (await fetched(`${UPDATES}?${query}`, download, MAX_ANSWER_BYTES)).toString();
  // One `<app>` per id asked; an unknown one closes itself, so each is read up to the next.
  for (const app of answer.split(/<app\b/).slice(1)) {
    const id = /^[^>]*\sappid="([a-p]{32})"/.exec(app)?.[1] ?? "";
    const attribute = (name: string) =>
      new RegExp(`<updatecheck\\b[^>]*\\s${name}="([^"]*)"`)
        .exec(app)?.[1]
        ?.replaceAll("&amp;", "&");
    const version = attribute("version");
    const url = attribute("codebase");
    if (!asked.includes(id) || !version || !url || !GOOGLE_HOSTS.test(url)) continue;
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
  const opened = openCrx(await fetched(url, download, MAX_PACKAGE_BYTES));
  if (opened.id !== id) throw new Error("The package is another extension's");
  return opened;
}
