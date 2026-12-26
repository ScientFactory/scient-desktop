/** Interpret an upstream failure without consuming the response forwarded to the agent. */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { type CredentialSet, redactJsonValue } from "./ConnectorRedaction.ts";
import type { ConnectorRecord } from "./ConnectorStateStore.ts";

/** Error codes a service uses when it refuses the credential itself, read case-insensitively. */
const CREDENTIAL_ERROR_CODES = new Set([
  "invalid_token",
  "insufficient_scope",
  "invalid_api_key",
  "unauthorized",
  "unauthenticated",
  "authentication_error",
]);
const CREDENTIAL_EVIDENCE_MAX_BYTES = 16 * 1024;
const decodeJsonText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;

export type ForbiddenClassification = "none" | "insufficient-scope" | "bad-credential";

/**
 * The `error` auth-param of the Bearer challenge in a `WWW-Authenticate` value (RFC 9110 §11.6.1):
 * read token by token, so a quoted value or another scheme's parameters never count.
 */
export const bearerChallengeError = (header: string | null): string | undefined => {
  if (header === null) return undefined;
  const token = /[!#$%&'*+.^_`|~0-9A-Za-z-]+/y;
  const quoted = /"((?:[^"\\]|\\.)*)"/y;
  let index = 0;
  let scheme: string | undefined;
  const skip = (pattern: RegExp) => {
    pattern.lastIndex = index;
    const match = pattern.exec(header);
    if (match !== null) index = pattern.lastIndex;
    return match;
  };
  while (index < header.length) {
    skip(/[\s,]*/y);
    const name = skip(token)?.[0];
    if (name === undefined) return undefined;
    skip(/[ \t]*/y);
    if (header[index] !== "=") {
      // A new challenge: its scheme, then token68 (consumed up to the next comma) or parameters.
      scheme = name.toLowerCase();
      skip(/[ \t]*/y);
      skip(/[A-Za-z0-9\-._~+/]+=*(?=[ \t]*(?:,|$))/y);
      continue;
    }
    index += 1;
    skip(/[ \t]*/y);
    const value =
      header[index] === '"' ? skip(quoted)?.[1]?.replace(/\\(.)/gu, "$1") : skip(token)?.[0];
    if (value === undefined) return undefined;
    if (scheme === "bearer" && name.toLowerCase() === "error") return value.toLowerCase();
  }
  return undefined;
};

const classifyCredentialCode = (parsed: unknown): ForbiddenClassification => {
  const error = fieldOf(parsed, "error");
  const candidates = [
    error,
    fieldOf(parsed, "code"),
    fieldOf(parsed, "error_code"),
    fieldOf(error, "code"),
    fieldOf(error, "type"),
    fieldOf(error, "status"),
  ]
    .filter((code): code is string => typeof code === "string")
    .map((code) => code.toLowerCase());
  if (candidates.includes("insufficient_scope")) return "insufficient-scope";
  if (candidates.some((code) => CREDENTIAL_ERROR_CODES.has(code))) return "bad-credential";
  return "none";
};

/** A short error body as text; undefined when it is too long, cut off, or either signal aborts. */
const readBounded = async (
  body: ReadableStream<Uint8Array>,
  interrupted: AbortSignal,
  signal: AbortSignal,
): Promise<string | undefined> => {
  const reader = body.getReader();
  const stop = () => void reader.cancel().catch(() => undefined);
  interrupted.addEventListener("abort", stop, { once: true });
  signal.addEventListener("abort", stop, { once: true });
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  try {
    while (size < CREDENTIAL_EVIDENCE_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    return undefined;
  } finally {
    stop();
    interrupted.removeEventListener("abort", stop);
    signal.removeEventListener("abort", stop);
  }
  return size >= CREDENTIAL_EVIDENCE_MAX_BYTES ? undefined : Buffer.concat(chunks).toString("utf8");
};

/** The JSON-RPC error in a refused request's body, credentials hidden. */
export const rpcErrorIn = (response: Response, signal: AbortSignal, credentials: CredentialSet) =>
  Effect.promise(async (interrupted) => {
    if (response.body === null) return undefined;
    const text = await readBounded(response.body, interrupted, signal);
    const error = fieldOf(
      text === undefined ? undefined : Option.getOrUndefined(decodeJsonText(text)),
      "error",
    );
    const code = fieldOf(error, "code");
    const message = fieldOf(error, "message");
    if (typeof code !== "number" || !Number.isInteger(code) || typeof message !== "string")
      return undefined;
    // A number that is a credential can't be hidden in place, so it refuses the whole error.
    return redactJsonValue({ code, message, data: fieldOf(error, "data") }, credentials) as
      | { readonly code: number; readonly message: string; readonly data?: unknown }
      | undefined;
  });

/**
 * Classifies an HTTP 403 using bounded header/JSON inspection: distinguishes revoked/invalid
 * credentials from insufficient OAuth scopes and ordinary access-policy denials.
 */
const classifyForbiddenResponse = (response: Response, signal: AbortSignal) =>
  Effect.promise(async (interrupted): Promise<ForbiddenClassification> => {
    // RFC 6750: only the challenge's error code says why; a bare realm is a policy answer.
    const challengeError = bearerChallengeError(response.headers.get("www-authenticate"));
    if (challengeError === "insufficient_scope") return "insufficient-scope";
    if (challengeError === "invalid_token") return "bad-credential";
    const body = response.body;
    if (!(response.headers.get("content-type")?.toLowerCase() ?? "").includes("json")) {
      return "none";
    }
    if (body === null) return "none";
    const text = await readBounded(body, interrupted, signal);
    if (text === undefined) return "none";
    return decodeJsonText(text).pipe(
      Option.map(classifyCredentialCode),
      Option.getOrElse((): ForbiddenClassification => "none"),
    );
  });

/** Only inspect a hosted 403 when the request carried a credential. A plain denial leaves it valid. */
export const credentialVerdict =
  (record: ConnectorRecord, signal: AbortSignal) =>
  (response: Response, secrets: ReadonlyArray<string | undefined>) => {
    if (response.status === 401) return Effect.succeed({ refused: true, forbidden: undefined });
    if (
      response.status !== 403 ||
      record.local !== undefined ||
      !secrets.some((secret) => secret !== undefined)
    )
      return Effect.succeed({ refused: false, forbidden: undefined });
    return Effect.suspend(() => {
      const evidence = response.clone();
      return classifyForbiddenResponse(evidence, signal).pipe(
        // An unread copy would hold the original body back.
        Effect.ensuring(Effect.sync(() => void evidence.body?.cancel().catch(() => undefined))),
        Effect.map((forbidden) => ({ refused: forbidden === "bad-credential", forbidden })),
      );
    });
  };
