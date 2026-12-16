import {
  AccountSetupPage,
  AccountsError,
  type AccountSignInAsPersonInput,
} from "@t3tools/contracts";
import { singleAuthenticatorEntry } from "@t3tools/shared/scientAuthenticatorExport";
import { openPageSecrets } from "@t3tools/shared/scientPageSeal";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import { readQr } from "./twoFactorSetup.ts";
import { parseAuthenticatorExport, isAuthenticatorExport } from "./authenticatorImport.ts";
import { hujiAuthenticator, parseTotp } from "./signIn/totp.ts";

type Setup = NonNullable<AccountSignInAsPersonInput["hujiSetup"]>;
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
  return { key: [...choices][0], pin: data.pin ?? setup.pin, seal: h };
}

// Migration messages omit the interval. An explicit enrollment period is authoritative.
// Compare with the person's phone locally. Never guess by submitting multiple codes.
export function matchedHujiKey(value: string, sample: string, now: number) {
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
  const explicit =
    !migration && value.startsWith("otpauth://") && new URL(value).searchParams.has("period");
  const matches = ([30, 60] as const).filter((period) => {
    if (explicit && parsed.period !== period) return false;
    parsed.period = period;
    return parsed.generate({ timestamp: now }) === sample;
  });
  if (matches.length !== 1 || !matches[0]) throw Error();
  parsed.period = matches[0];
  return hujiAuthenticator(parsed.toString(), matches[0]).toString();
}

export const prepareHuji = Effect.fn("Accounts.prepareHuji")(function* (
  input: AccountSignInAsPersonInput,
  sealKey: Buffer | undefined,
) {
  const setup = input.hujiSetup;
  if (!setup) return input;
  const now = yield* Clock.currentTimeMillis;
  return yield* Effect.try({
    try: () => {
      const data = enrollment(input, setup, sealKey, now);
      if (!data.key || !data.pin || input.tabId || input.discardIfUnfinished) throw Error();
      const key = matchedHujiKey(data.key, setup.sample, now);
      if (data.seal) used.set(data.seal.sealId, data.seal.at + lifetime);
      return {
        accountId: input.accountId,
        threadId: input.threadId,
        hujiSetup: { id: setup.id, updatedAt: setup.updatedAt, key, pin: data.pin, sample: "" },
      };
    },
    catch: () =>
      new AccountsError({
        reason: "invalid-input",
        message:
          "No sign-in attempted. Check the setup and enter a fresh code from your phone. Use a QR for just the HUJI entry.",
      }),
  });
});
