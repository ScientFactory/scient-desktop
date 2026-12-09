import { msg, useMessages } from "gt-react";

/*
 * Why a video (or audio) preview could not be shown, in a few words for the
 * "Video unavailable" line. Two signals feed it: the error the server returned
 * when it refused to sign the file's URL, and the media element's own error
 * once the browser tried to play it.
 */

export type MediaUnavailableReason =
  | "not-found"
  | "in-use"
  | "no-permission"
  | "no-file-access"
  | "unreadable"
  | "unsupported-format";

/** `msg()` strings: resolve them where they show. */
const MEDIA_UNAVAILABLE_REASON_MESSAGES = {
  "not-found": msg("File not found"),
  "in-use": msg("File is in use by another program"),
  "no-permission": msg("No permission to read this file"),
  "no-file-access": msg(
    "This connection cannot read host files. Pair again with a new link to view it.",
  ),
  unreadable: msg("Couldn't open the file"),
  "unsupported-format": msg("This video format can't be played here"),
} as const satisfies Record<MediaUnavailableReason, string>;

const NOT_FOUND_TAGS = new Set([
  "AssetWorkspaceAssetNotFoundError",
  "AssetEnvironmentFileNotFoundError",
  "WorkspaceRootNotExistsError",
]);

// Node's errno codes (libuv reports a Windows sharing violation as EBUSY and
// access denied as EPERM), and the tags Effect's FileSystem gives them.
const CODE_REASONS: Readonly<Record<string, MediaUnavailableReason>> = {
  EBUSY: "in-use",
  ETXTBSY: "in-use",
  Busy: "in-use",
  EACCES: "no-permission",
  EPERM: "no-permission",
  PermissionDenied: "no-permission",
  ENOENT: "not-found",
  ENOTDIR: "not-found",
  NotFound: "not-found",
};

// Over the wire a server-side cause keeps only its name, message and cause, so
// the code is read from the message as well: Node writes "EBUSY: resource busy
// or locked, open '…'", Effect writes "Busy: FileSystem.stat (…)".
const MESSAGE_CODE = /^(E[A-Z]+|Busy|PermissionDenied|NotFound):/;

const field = (value: object, key: string): unknown =>
  key in value ? (value as Record<string, unknown>)[key] : undefined;

function causeReason(value: object): MediaUnavailableReason | null {
  const tag = field(value, "_tag");
  const name = field(value, "name");
  if (
    (typeof tag === "string" && NOT_FOUND_TAGS.has(tag)) ||
    (typeof name === "string" && NOT_FOUND_TAGS.has(name))
  ) {
    return "not-found";
  }
  const code = field(value, "code");
  if (typeof code === "string" && CODE_REASONS[code]) return CODE_REASONS[code];
  const platformReason = field(value, "reason");
  if (typeof platformReason === "object" && platformReason !== null) {
    const platformTag = field(platformReason, "_tag");
    if (typeof platformTag === "string" && CODE_REASONS[platformTag]) {
      return CODE_REASONS[platformTag];
    }
  }
  const message = field(value, "message");
  const messageCode = typeof message === "string" ? MESSAGE_CODE.exec(message)?.[1] : undefined;
  return (messageCode && CODE_REASONS[messageCode]) || null;
}

/** The reason behind a failed asset URL: the server's error, or the connection's missing access. */
export function assetUrlFailureReason(failure: {
  readonly reason?: "missing-file-access";
  readonly error?: unknown;
}): MediaUnavailableReason {
  if (failure.reason === "missing-file-access") return "no-file-access";
  let current: unknown = failure.error;
  // The first cause that names a reason wins; the outer error is usually generic.
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth++) {
    const reason = causeReason(current);
    if (reason) return reason;
    current = field(current, "cause");
  }
  return "unreadable";
}

// MediaError codes.
const MEDIA_ERR_ABORTED = 1;
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;

/**
 * Browsers give an unplayable format and a failed download the same code and hide
 * the detail across origins, so that case fetches the first byte: if it arrives,
 * the format is the problem. Null when it cannot be told.
 */
export async function videoElementFailureReason(
  error: { readonly code: number } | null,
  src: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MediaUnavailableReason | null> {
  if (error?.code === MEDIA_ERR_ABORTED) return null;
  if (error?.code === MEDIA_ERR_DECODE) return "unsupported-format";
  if (error?.code === MEDIA_ERR_NETWORK) return "unreadable";
  try {
    const response = await fetchImpl(src, { headers: { Range: "bytes=0-0" }, cache: "no-store" });
    // A host that ignores Range would send the whole file; the status is all that is needed.
    void response.body?.cancel().catch(() => {});
    // The asset route also answers 404 for an expired link or a file it cannot open.
    return response.ok ? "unsupported-format" : "unreadable";
  } catch {
    return null;
  }
}

/** Resolves a reason in the language on screen. */
export function useMediaUnavailableReasonText(): (reason: MediaUnavailableReason) => string {
  const messages = useMessages();
  return (reason) => messages(MEDIA_UNAVAILABLE_REASON_MESSAGES[reason]);
}
