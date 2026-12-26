import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientLinkPreview } from "@t3tools/contracts/scientSources";
import { readLinkPreview } from "../sources/client";

type Value = ScientLinkPreview | null;
const MAX_ENTRIES = 48;
/** For all pictures together, in characters of their data addresses. */
const MAX_PICTURES = 6 * 1024 * 1024;
/** A site that refused is not asked again on every pass of the pointer. */
const FAILED_MS = 30_000;
const cache = new Map<string, { until: number; value: Value }>();
const pending = new Map<string, Promise<Value>>();
const previewsKey = (env: EnvironmentId, url: string) => JSON.stringify([env, url]);

function trim() {
  let pictures = 0;
  for (const { value } of cache.values()) pictures += value?.thumbnail.length ?? 0;
  for (const [key, { value }] of cache) {
    if (cache.size <= MAX_ENTRIES && pictures <= MAX_PICTURES) return;
    pictures -= value?.thumbnail.length ?? 0;
    cache.delete(key);
  }
}

export function cachedLink(env: EnvironmentId, url: string) {
  const entry = cache.get(previewsKey(env, url));
  return entry && entry.until > Date.now() ? entry.value : undefined;
}

export function getLink(
  env: EnvironmentId,
  url: string,
  thumbnail: boolean,
  read = readLinkPreview,
): Promise<Value> {
  const held = cachedLink(env, url);
  if (held !== undefined && (!thumbnail || held?.thumbnail || !held?.image))
    return Promise.resolve(held);
  const key = previewsKey(env, url);
  const request = key + String(thumbnail);
  const active = pending.get(request);
  if (active) return active;
  const load = read(env, url, thumbnail)
    .catch(() => null)
    .then((value) => {
      if (!value && thumbnail) return value;
      cache.delete(key);
      cache.set(key, { value, until: Date.now() + (value?.cacheMs ?? FAILED_MS) });
      trim();
      return value;
    })
    .finally(() => pending.delete(request));
  pending.set(request, load);
  return load;
}

/**
 * Hands over the text as soon as it is known, then the finished preview with its picture. The
 * picture is only asked for while someone is still on the link.
 */
export async function readLink(
  env: EnvironmentId,
  url: string,
  wanted: () => boolean,
  onText?: (value: Value) => void,
  read = readLinkPreview,
): Promise<Value> {
  const value = await getLink(env, url, false, read);
  onText?.(value);
  if (!value?.image || value.thumbnail || !wanted()) return value;
  return (await getLink(env, url, true, read)) ?? value;
}
