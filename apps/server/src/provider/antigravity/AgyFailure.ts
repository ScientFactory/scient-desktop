import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { antigravityResetAt, antigravityStatusError } from "../acp/AntigravityTurnOutcome.ts";

/** Why a headless `agy` run failed, in words fit for the chat. */
export const AgyFailure = Schema.Struct({
  message: Schema.String,
  usageLimit: Schema.Boolean,
  /** ISO time the limit resets, when agy states it. */
  resetAt: Schema.optionalKey(Schema.String),
  /** The API's status name, such as `RESOURCE_EXHAUSTED`. */
  code: Schema.optionalKey(Schema.String),
  httpStatus: Schema.optionalKey(Schema.Number),
});
export type AgyFailure = typeof AgyFailure.Type;

/**
 * The machine-readable line `agy` ends a failed run's stderr with, after a plain "error: …" line.
 * It writes the line, and exits, also after a `result` event that already reported the failure.
 */
const AGY_ERROR_LINE = /(?:^|\n)AGY_ERROR: ([^\r\n]+)\s*$/u;
const decodeAgyError = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      short_error: Schema.String,
      status: Schema.optionalKey(Schema.String),
      error_code: Schema.optionalKey(Schema.Number),
      code_kind: Schema.optionalKey(Schema.String),
    }),
  ),
);
/** A `result` event states a spent quota only in words. */
const QUOTA_MESSAGE = /\bquota (?:has been )?(?:reached|exceeded|exhausted)\b/iu;

export const isAgyFailureReport = (stderr: string): boolean => AGY_ERROR_LINE.test(stderr);

/**
 * Whether a run's last report repeats the failure its `result` stated. The report can word it
 * differently: it adds the API status, and a spent quota's countdown moves on.
 */
export const isSameAgyFailure = (stated: AgyFailure, reported: AgyFailure): boolean =>
  (stated.usageLimit && reported.usageLimit) ||
  stated.message.includes(reported.message) ||
  reported.message.includes(stated.message);

/** Reads a failed `result` event's error, or the stderr of a run that ended itself. */
export function agyFailure(text: string, now: DateTime.Utc): AgyFailure {
  const line = AGY_ERROR_LINE.exec(text)?.[1];
  const report = line === undefined ? undefined : Option.getOrUndefined(decodeAgyError(line));
  // Some reports are plain text after the marker.
  const stated = report?.short_error ?? line ?? text.trim().replace(/^error:\s*/iu, "");
  const api = antigravityStatusError(stated);
  const message = (api?.[2] ?? stated).trim();
  const code = api?.[3] ?? report?.status;
  const httpStatus =
    api !== null ? Number(api[1]) : report?.code_kind === "http" ? report.error_code : undefined;
  const usageLimit =
    httpStatus === 429 || code === "RESOURCE_EXHAUSTED" || QUOTA_MESSAGE.test(message);
  const resetAt = usageLimit ? antigravityResetAt(message, now) : undefined;
  return {
    message,
    usageLimit,
    ...(resetAt === undefined ? {} : { resetAt }),
    ...(code === undefined ? {} : { code }),
    ...(httpStatus === undefined ? {} : { httpStatus }),
  };
}
