import {
  AccountSetupPage,
  AccountsError,
  type AccountSignInAsPersonInput,
} from "@t3tools/contracts/scient/accounts";
import {
  hasAuthenticatorPeriod,
  singleAuthenticatorEntry,
} from "@t3tools/shared/scientAuthenticatorExport";
import { openPageSecrets } from "@t3tools/shared/scientPageSeal";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import { readQr } from "@t3tools/shared/scientSetupQr";
import { parseAuthenticatorExport, isAuthenticatorExport } from "./authenticatorImport.ts";
import { HujiTrial } from "./hujiDiagnostics.ts";
import { hujiAuthenticator, parseTotp } from "./signIn/totp.ts";

type Setup = NonNullable<AccountSignInAsPersonInput["hujiSetup"]>;
type Capture = { readonly sealId: string; readonly end: number };
export type PreparedSignIn = AccountSignInAsPersonInput & {
  readonly hujiSetup?: (Setup & { readonly capture?: Capture }) | undefined;
};
const header = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      offer: Schema.Literal("huji"),
      origin: Schema.Literal("https://gauth.huji.ac.il"),
      accountId: Schema.String,
      updatedAt: Schema.String,
      at: Schema.Number,
      sealId: Schema.String,
    }),
  ),
);
const read = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      setup: AccountSetupPage,
      pin: Schema.optional(Schema.String.check(Schema.isPattern(/^\d{4}$/))),
    }),
  ),
);
const used = new Map<string, number>();
// The same still-valid capture can be retried before dispatch. Never transmit its identity.
const attempts = new Map<string, number>();
const lifetime = 10 * 60_000;

function enrollment(
  input: AccountSignInAsPersonInput,
  setup: Setup,
  key: Buffer | undefined,
  now: number,
) {
  if (!setup.sealed) return { key: setup.key, pin: setup.pin };
  const opened = key && openPageSecrets(key, setup.sealed);
  if (!opened || setup.key) throw Error();
  const h = header(opened.header);
  for (const [id, end] of used) if (end <= now) used.delete(id);
  if (
    h.accountId !== input.accountId ||
    h.updatedAt !== setup.updatedAt ||
    h.at > now ||
    now - h.at >= lifetime ||
    used.has(h.sealId)
  )
    throw Error();
  const data = read(opened.text);
  if (data.id !== setup.id) throw Error();
  const choices = new Set(
    [...data.setup.uris, ...data.setup.images.map(readQr)].filter(
      (s): s is string => !!s && s.startsWith("otpauth://totp/"),
    ),
  );
  if (choices.size !== 1) throw Error();
  // A fresh enrollment with no stated period follows the 30-second TOTP default
  // (RFC 6238 §4.2). Keep explicit settings and local sample matching authoritative.
  // Never try a second period against HUJI.
  const uri = new URL([...choices][0]!);
  const assumed = !setup.sample && !uri.searchParams.has("period");
  if (assumed) uri.search += "&period=30";
  return { key: uri.href, pin: setup.pin ?? data.pin, seal: h, assumed };
}

const phoneCodeRequired = new Error("Phone code required");
const phoneCodeMismatch = new Error("Phone code mismatch");

// Migration messages omit the interval. An explicit enrollment period is authoritative.
// Compare with the person's phone locally. Never guess by submitting multiple codes.
export function matchedHujiKey(value: string, sample: string | undefined, now: number) {
  const migration = isAuthenticatorExport(value);
  if (migration) {
    if (!singleAuthenticatorEntry(value.trim())) throw Error();
    const keys = parseAuthenticatorExport(value);
    if (
      keys.length !== 1 ||
      !keys[0] ||
      !/(?:^|\W)huji(?:\W|$)/i.test(keys[0].issuer + " " + keys[0].account)
    )
      throw Error();
    value = keys[0].uri;
  }
  const parsed = parseTotp(value);
  if (parsed.digits !== 6 || /^\d{6,8}$/.test(value.trim())) throw Error();
  const uri = !migration && value.startsWith("otpauth://") ? new URL(value) : undefined;
  const explicit = !!uri?.searchParams.has("period");
  if (explicit && !hasAuthenticatorPeriod(value)) throw Error();
  // The library default isn't evidence for either HUJI interval. Never probe the site.
  if (!sample) {
    if (!explicit) throw phoneCodeRequired;
    if (parsed.period !== 30 && parsed.period !== 60) throw Error();
    return hujiAuthenticator(parsed.toString(), parsed.period).toString();
  }
  const matches = ([30, 60] as const).filter((period) => {
    if (explicit && parsed.period !== period) return false;
    parsed.period = period;
    const previous = now - period * 1000;
    return (
      parsed.generate({ timestamp: now }) === sample ||
      (previous >= 0 && parsed.generate({ timestamp: previous }) === sample)
    );
  });
  if (matches.length !== 1 || !matches[0]) throw phoneCodeMismatch;
  parsed.period = matches[0];
  return hujiAuthenticator(parsed.toString(), matches[0]).toString();
}

const invalidCapture = () =>
  new AccountsError({
    reason: "conflict",
    resetHujiSetup: true,
    message: "This HUJI setup is unavailable or expired. Import the HUJI entry again.",
  });

export function reportHujiFailure(input: PreparedSignIn, error: AccountsError) {
  const capture = input.hujiSetup?.capture;
  return capture && used.has(capture.sealId)
    ? new AccountsError({ reason: error.reason, message: error.message, resetHujiSetup: true })
    : error;
}
// Sign-ins for the same login are exclusive. Recheck expiry inside that lock,
// then consume immediately before dispatch, never on a preflight conflict.
export function checkHujiCapture(capture: Capture | undefined, now: number) {
  if (capture && (now >= capture.end || used.has(capture.sealId))) return invalidCapture();
  return undefined;
}
export function consumeHujiCapture(capture: Capture | undefined, now: number) {
  const error = checkHujiCapture(capture, now);
  if (error) return error;
  if (capture) used.set(capture.sealId, capture.end);
  return undefined;
}

export const prepareHuji = Effect.fn("Accounts.prepareHuji")(function* (
  input: AccountSignInAsPersonInput,
  sealKey: Buffer | undefined,
): Effect.fn.Return<PreparedSignIn, AccountsError> {
  const setup = input.hujiSetup;
  if (!setup) return input;
  const trial = yield* HujiTrial;
  const now = yield* Clock.currentTimeMillis;
  const data = yield* Effect.try({
    try: () => enrollment(input, setup, sealKey, now),
    catch: invalidCapture,
  });
  return yield* Effect.try({
    try: () => {
      if (!data.key || !data.pin || input.tabId || input.discardIfUnfinished) throw Error();
      if (trial)
        trial.timing = data.assumed
          ? "default"
          : hasAuthenticatorPeriod(data.key)
            ? "explicit"
            : setup.sample
              ? "sample"
              : "unknown";
      const key = matchedHujiKey(data.key, setup.sample, now);
      if (trial) {
        trial.stage = "preflight";
        if (data.seal) {
          for (const [id, end] of attempts) if (end <= now) attempts.delete(id);
          trial.retry = attempts.has(data.seal.sealId);
          attempts.set(data.seal.sealId, data.seal.at + lifetime);
        }
      }
      return {
        accountId: input.accountId,
        threadId: input.threadId,
        hujiSetup: {
          id: setup.id,
          updatedAt: setup.updatedAt,
          key,
          pin: data.pin,
          ...(setup.email === undefined ? {} : { email: setup.email }),
          ...(data.seal
            ? { capture: { sealId: data.seal.sealId, end: data.seal.at + lifetime } }
            : {}),
        },
      };
    },
    catch: (error) => {
      if (trial && error === phoneCodeRequired) trial.stage = "sample_required";
      if (trial && error === phoneCodeMismatch) trial.stage = "sample_mismatch";
      return new AccountsError({
        reason: "invalid-input",
        message:
          error === phoneCodeRequired
            ? "Enter a current HUJI code to confirm the timing."
            : error === phoneCodeMismatch
              ? "This code doesn’t match. Try the next code from the same HUJI entry. Nothing was sent."
              : "Couldn’t read this setup. Choose the original HUJI QR or key. Nothing was sent.",
      });
    },
  });
});
