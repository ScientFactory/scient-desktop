// oxlint-disable effecttsgo/node-builtin-import -- Synthetic one-use test seals.
import * as NodeCrypto from "node:crypto";
import { AccountId, AccountsError, ThreadId } from "@t3tools/contracts";
import { sealPageSecrets } from "@t3tools/shared/scientPageSeal";
import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import { TestClock } from "effect/testing";
import { TOTP } from "otpauth";
import { consumeHujiCapture, reportHujiFailure, matchedHujiKey, prepareHuji } from "./hujiSetup.ts";
import { HujiTrial, observeHujiTrial } from "./hujiDiagnostics.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import { parseTotp } from "./signIn/totp.ts";
import { makeTestAnalytics } from "../../../testkit/AnalyticsFixtures.ts";

it("checks timing locally, including keys without an interval", () => {
  const timestamp = 1723456789000;
  for (const period of [30, 60]) {
    const token = new TOTP({ period, secret: "JBSWY3DPEHPK3PXP" });
    const sample = token.generate({ timestamp });
    expect(parseTotp(matchedHujiKey(token.secret.base32, sample, timestamp)).period).toBe(period);
    expect(parseTotp(matchedHujiKey(token.toString(), sample, timestamp)).period).toBe(period);
    const missing = new URL(token.toString());
    missing.searchParams.delete("period");
    expect(() => matchedHujiKey(missing.href, undefined, timestamp)).toThrow();
    expect(parseTotp(matchedHujiKey(missing.href, sample, timestamp)).period).toBe(period);
    expect(() => matchedHujiKey(token.toString() + "&period=30", undefined, timestamp)).toThrow();
    const rollover = timestamp + period * 1000;
    expect(parseTotp(matchedHujiKey(token.secret.base32, sample, rollover)).period).toBe(period);
    expect(() => matchedHujiKey(token.toString(), sample, rollover + period * 1000)).toThrow();
    token.period = period === 30 ? 60 : 30;
    expect(() => matchedHujiKey(token.toString(), sample, timestamp)).toThrow();
  }
});

it.effect("binds a HUJI capture to the login, ID, revision and time, and consumes it once", () =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const token = new TOTP({ period: 60 });
    const key = NodeCrypto.randomBytes(32);
    const accountId = AccountId.make("acc_synthetic01");
    const id = "123456789";
    const updatedAt = "2026-12-01T00:00:00.000Z";
    const input = (at: number, uris = [token.toString()]) => ({
      accountId,
      threadId: ThreadId.make("scient-accounts-check"),
      hujiSetup: {
        id,
        updatedAt,
        email: "reader@mail.huji.ac.il",
        sample: token.generate({ timestamp: now }),
        sealed: sealPageSecrets(
          key,
          { at, offer: "huji", accountId, updatedAt, origin: "https://gauth.huji.ac.il" },
          JSON.stringify({ id, setup: { uris, images: [] }, pin: "1234" }),
        )!,
      },
    });
    const valid = input(now);
    for (const wrong of [
      input(now - 600001),
      input(now + 1),
      input(now, [token.toString(), new TOTP().toString()]),
      { ...valid, accountId: AccountId.make("acc_synthetic02") },
      { ...valid, hujiSetup: { ...valid.hujiSetup, id: "987654321" } },
      { ...valid, hujiSetup: { ...valid.hujiSetup, updatedAt: "2026-12-02T00:00:00.000Z" } },
    ]) {
      expect((yield* Effect.result(prepareHuji(wrong, key)))._tag).toBe("Failure");
    }
    const { sample: _sample, ...withoutSample } = valid.hujiSetup;
    const automatic = yield* prepareHuji({ ...valid, hujiSetup: withoutSample }, key);
    expect(automatic.hujiSetup?.key === token.toString()).toBe(true);
    const fromHuji = (uri: string) =>
      prepareHuji(
        {
          ...valid,
          hujiSetup: { ...withoutSample, sealed: input(now, [uri]).hujiSetup.sealed },
        },
        key,
      );
    const omitted = new URL(
      `otpauth://totp/OTP?secret=${token.secret.base32}&issuer=Hebrew%20University`,
    );
    const timing = (uri: string) =>
      observeHujiTrial(
        undefined,
        "guided",
        Effect.gen(function* () {
          const prepared = yield* fromHuji(uri);
          const { period, issuer } = parseTotp(prepared.hujiSetup!.key!);
          return { source: (yield* HujiTrial)?.timing, period, issuer };
        }),
      );
    expect(yield* timing(omitted.href)).toEqual({
      source: "default",
      period: 30,
      issuer: "Hebrew University",
    });
    for (const period of [30, 60])
      expect(yield* timing(omitted.href + "&period=" + period)).toEqual({
        source: "explicit",
        period,
        issuer: "Hebrew University",
      });
    for (const period of ["", "120", "60&period=30"]) {
      expect((yield* Effect.result(fromHuji(omitted.href + "&period=" + period)))._tag).toBe(
        "Failure",
      );
    }
    const prepared = yield* prepareHuji(valid, key);
    expect(prepared.hujiSetup?.key === token.toString()).toBe(true);
    expect(prepared.hujiSetup?.email).toBe("reader@mail.huji.ac.il");
    const conflict = new AccountsError({ reason: "conflict", message: "Busy." });
    expect(reportHujiFailure(prepared, conflict).resetHujiSetup).toBeUndefined();
    const retry = yield* prepareHuji(
      { ...valid, hujiSetup: { ...valid.hujiSetup, pin: "4321" } },
      key,
    );
    expect(retry.hujiSetup?.pin).toBe("4321");
    const capture = retry.hujiSetup?.capture;
    expect(capture).toBeDefined();
    expect(consumeHujiCapture(capture, now + 600000)?.resetHujiSetup).toBe(true);
    expect(consumeHujiCapture(capture, now)).toBeUndefined();
    expect(consumeHujiCapture(prepared.hujiSetup?.capture, now)?.resetHujiSetup).toBe(true);
    expect(reportHujiFailure(prepared, conflict).resetHujiSetup).toBe(true);
    expect((yield* Effect.result(prepareHuji(valid, key)))._tag).toBe("Failure");
  }),
);

it("uses enrollment timing without a phone, but never guesses for an unlabelled key", () => {
  const now = 1723456789000;
  for (const period of [30, 60]) {
    const token = new TOTP({ period });
    expect(parseTotp(matchedHujiKey(token.toString(), undefined, now)).period).toBe(period);
    expect(() => matchedHujiKey(token.secret.base32, undefined, now)).toThrow();
  }
  expect(() => matchedHujiKey(new TOTP({ period: 120 }).toString(), undefined, now)).toThrow();
});

it.effect("reports local setup failures without the input and isolates failed telemetry", () =>
  Effect.gen(function* () {
    const events: unknown[] = [];
    const analytics = AnalyticsService.of({
      ...makeTestAnalytics(),
      flush: Effect.void,
      record: (name, properties) =>
        Effect.sync(() => {
          events.push({ name, properties });
          throw Error("synthetic analytics failure");
        }),
    });
    const input = {
      accountId: AccountId.make("acc_synthetic01"),
      threadId: ThreadId.make("scient-accounts-check"),
      hujiSetup: {
        id: "123456789",
        pin: "1234",
        updatedAt: "2026-12-01T00:00:00.000Z",
        key: "JBSWY3DPEHPK3PXP",
      },
    };
    const failed = yield* Effect.flip(
      observeHujiTrial(analytics, "import", prepareHuji(input, undefined)),
    );
    expect(failed.message).toContain("confirm the timing");
    expect(events).toEqual([
      {
        name: "feature.used",
        properties: {
          feature: "accounts.huji_trial",
          variant: "import",
          stage: "sample_required",
          timing: "unknown",
          interval: "unknown",
          outcome: "error",
          response: "none",
          refusalBefore: false,
          navigation: "unknown",
        },
      },
    ]);
    yield* Effect.flip(
      observeHujiTrial(
        analytics,
        "guided",
        prepareHuji({ ...input, hujiSetup: { ...input.hujiSetup, sealed: "invalid" } }, undefined),
      ),
    );
    expect(events.at(-1)).toMatchObject({ properties: { stage: "conflict", outcome: "error" } });
    yield* TestClock.adjust("1 hour");
    const now = yield* Clock.currentTimeMillis;
    const sample = new TOTP({ period: 30, secret: input.hujiSetup.key }).generate({
      timestamp: now,
    });
    const source = yield* observeHujiTrial(
      analytics,
      "import",
      Effect.gen(function* () {
        yield* prepareHuji({ ...input, hujiSetup: { ...input.hujiSetup, sample } }, undefined);
        return yield* Effect.currentSpan.pipe(Effect.orDie);
      }),
    );
    expect(source.name).toBe("Accounts.hujiTrial");
    expect(Object.fromEntries(source.attributes)).toMatchObject({
      "huji.route": "import",
      "huji.stage": "preflight",
      "huji.timingSource": "sample",
    });
    expect(JSON.stringify(Object.fromEntries(source.attributes))).not.toContain(
      input.hujiSetup.key,
    );
  }),
);
