import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";

import { makeCliproxyApi } from "./cliproxyApi.ts";

const config = {
  kind: "cliproxy",
  url: "http://hub.test:8317",
  managementKey: "management-secret",
  enabled: true,
} as const;
const accounts = [
  {
    id: "first.json",
    auth_index: "a",
    provider: "codex",
    email: "first@example.com",
    id_token: { chatgpt_account_id: "account-a" },
  },
  {
    id: "second.json",
    auth_index: "b",
    provider: "codex",
    email: "second@example.com",
    id_token: { chatgpt_account_id: "account-b" },
  },
];
const credit = (id: string, expires_at = "2099-01-01T00:00:00Z") => ({
  id,
  expires_at,
  status: "available",
  reset_type: "codex_rate_limits",
});
const RequestBody = Schema.Struct({
  auth_index: Schema.String,
  method: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  header: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  data: Schema.optional(Schema.String),
});
type RequestBody = typeof RequestBody.Type;
const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(RequestBody));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function fixture(
  options: {
    accounts?: Array<{
      id: string;
      auth_index: string;
      provider: string;
      email?: string;
      disabled?: boolean;
      project_id?: string;
      id_token?: { chatgpt_account_id: string; plan_type?: string; chatgpt_plan_type?: string };
    }>;
    upstream?: (request: RequestBody) => { status: number; body: unknown };
    cooldownStatus?: number;
    models?: (name: string) => Response;
  } = {},
) {
  const requests: Array<{ path: string; body?: RequestBody }> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      expect(request.headers.authorization).toBe("Bearer management-secret");
      const path = new URL(request.url).pathname;
      const body =
        request.body._tag === "Uint8Array"
          ? decodeRequest(new TextDecoder().decode(request.body.body))
          : undefined;
      requests.push({ path, ...(body ? { body } : {}) });
      if (path.endsWith("/auth-files/models"))
        return HttpClientResponse.fromWeb(
          request,
          options.models?.(new URL(request.url).searchParams.get("name")!) ??
            Response.json({}, { status: 404 }),
        );
      if (path.endsWith("/auth-files"))
        return HttpClientResponse.fromWeb(
          request,
          Response.json({ files: options.accounts ?? accounts }),
        );
      if (path.endsWith("/reset-quota"))
        return HttpClientResponse.fromWeb(
          request,
          Response.json({}, { status: options.cooldownStatus ?? 200 }),
        );
      expect(path).toMatch(/\/v0\/management\/api-call$/);
      expect(body?.header?.Authorization).toBe("Bearer $TOKEN$");
      const upstream = options.upstream?.(body!) ?? {
        status: 200,
        body: body?.url?.endsWith("/consume")
          ? { code: "reset" }
          : body?.url?.endsWith("/rate-limit-reset-credits")
            ? {
                credits: [
                  credit("later", "2099-02-01T00:00:00Z"),
                  credit("first"),
                  credit("expired", "2000-01-01T00:00:00Z"),
                  { ...credit("used"), status: "redeemed" },
                ],
              }
            : {
                plan_type: "pro",
                rate_limit: {
                  secondary_window: {
                    used_percent: 78,
                    reset_at: 4070908800,
                    limit_window_seconds: 604800,
                  },
                },
              },
      };
      return HttpClientResponse.fromWeb(
        request,
        Response.json({ status_code: upstream.status, body: encodeJson(upstream.body) }),
      );
    }),
  );
  return {
    requests,
    api: makeCliproxyApi.pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provide(NodeCrypto.layer),
    ),
  };
}

// T3 dropped Antigravity usage limits; Scient keeps them.
describe("CLIProxyAPI Antigravity accounts (Scient)", () => {
  const antigravitySummary = {
    buckets: [
      {
        bucketId: "gemini-weekly",
        window: "weekly",
        remainingFraction: 0.75,
        resetTime: "2099-01-01T00:00:00Z",
      },
    ],
  };

  it.effect("reads an Antigravity summary and keys the account by its Google ID", () =>
    Effect.gen(function* () {
      const test = fixture({
        accounts: [
          {
            id: "antigravity-g@example.com.json",
            auth_index: "g",
            provider: "antigravity",
            email: "g@example.com",
            project_id: "project-7",
          },
        ],
        upstream: (request) => ({
          status: 200,
          body: request.url?.endsWith("/userinfo") ? { id: "google-42" } : antigravitySummary,
        }),
      });
      const {
        accounts: [account],
      } = yield* (yield* test.api).readAccounts(config);
      expect(account?.driver).toBe("antigravity");
      expect(account?.email).toBeUndefined();
      expect(account?.usageLimits.credentialFingerprint).toBe(
        // sha256("google-account\0google-42"), as a local Antigravity probe reports it.
        "136d4952771fd67a3600053f37492cbd05828712e0b1c89ebab03d4c22ab6554",
      );
      expect(account?.usageLimits.windows).toMatchObject([
        { id: "gemini-weekly", kind: "weekly", usedPercent: 25 },
      ]);
      const summary = test.requests.find((request) => request.body?.method === "POST")?.body;
      expect(summary?.url).toBe(
        "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary",
      );
      expect(summary?.data).toBe(encodeJson({ project: "project-7" }));
      expect(summary).toMatchObject({
        auth_index: "g",
        method: "POST",
        header: {
          Authorization: "Bearer $TOKEN$",
          "Content-Type": "application/json",
          "User-Agent":
            "antigravity/hub/2.24.0 (aidev_client; os_type=linux; arch=x64; cl=963137146)",
        },
      });
      const identityCalls = test.requests.filter((request) =>
        request.body?.url?.endsWith("/userinfo"),
      );
      expect(identityCalls).toHaveLength(1);
      expect(identityCalls[0]?.body).toMatchObject({
        method: "GET",
        url: "https://www.googleapis.com/oauth2/v2/userinfo",
        header: { Authorization: "Bearer $TOKEN$" },
      });
    }).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Architecture, "x64"),
    ),
  );

  it.effect("keeps Antigravity limits and listing email when its identity read fails", () =>
    Effect.gen(function* () {
      const test = fixture({
        accounts: [
          {
            id: "antigravity.json",
            auth_index: "g",
            provider: "antigravity",
            email: "g@example.com",
            project_id: "project-7",
          },
        ],
        upstream: (request) =>
          request.url?.endsWith("/userinfo")
            ? { status: 403, body: { error: "denied" } }
            : {
                status: 200,
                body: antigravitySummary,
              },
      });
      const { accounts: result } = yield* (yield* test.api).readAccounts(config);
      expect(result).toHaveLength(1);
      const [account] = result;
      expect(account).toMatchObject({ driver: "antigravity", email: "g@example.com" });
      expect(account?.usageLimits.credentialFingerprint).toBeUndefined();
      expect(account?.usageLimits.unavailable).toBeUndefined();
      expect(account?.usageLimits.windows).toMatchObject([
        { id: "gemini-weekly", kind: "weekly", usedPercent: 25 },
      ]);
    }),
  );
});

// These billing cases moved here when the Grok CLI provider, which shared the parsing, was retired.
describe("CLIProxyAPI Grok billing periods (Scient)", () => {
  const weekly = {
    type: "USAGE_PERIOD_TYPE_WEEKLY",
    start: "2026-09-11T03:10:30.159171+00:00",
    end: "2026-09-18T03:10:30.159171+00:00",
  };
  const monthly = {
    type: "USAGE_PERIOD_TYPE_MONTHLY",
    start: "2026-09-01T00:00:00.000Z",
    end: "2026-10-01T00:00:00.000Z",
  };
  const readWindows = Effect.fnUntraced(function* (body: unknown) {
    const test = fixture({
      accounts: [{ id: "xai.json", auth_index: "x", provider: "xai", email: "x@example.com" }],
      upstream: () => ({ status: 200, body }),
    });
    const { accounts: result } = yield* (yield* test.api).readAccounts(config);
    expect(result).toHaveLength(1);
    expect(result[0]?.usageLimits.unavailable).toBeUndefined();
    return result[0]?.usageLimits.windows;
  });

  it.effect.each([
    [
      "weekly",
      weekly,
      {
        kind: "weekly",
        label: "Weekly",
        resetsAt: "2026-09-18T03:10:30.159Z",
        windowDurationMins: 7 * 24 * 60,
      },
    ],
    [
      "monthly",
      monthly,
      {
        kind: "monthly",
        label: "Monthly",
        resetsAt: "2026-10-01T00:00:00.000Z",
        windowDurationMins: 30 * 24 * 60,
      },
    ],
  ] as const)(
    "shows zero use for a complete %s period with no percentage",
    ([, currentPeriod, window]) =>
      Effect.gen(function* () {
        expect(yield* readWindows({ config: { currentPeriod } })).toEqual([
          { id: "subscription", usedPercent: 0, ...window },
        ]);
      }),
  );

  it.effect.each([
    ["missing", undefined],
    ["untyped", { ...weekly, type: undefined }],
    ["daily", { ...weekly, type: "USAGE_PERIOD_TYPE_DAILY" }],
    ["open start", { ...weekly, start: undefined }],
    ["open end", { ...weekly, end: undefined }],
    ["invalid start", { ...weekly, start: "invalid" }],
    ["invalid end", { ...weekly, end: "invalid" }],
    ["empty", { ...weekly, start: weekly.end }],
    ["reversed", { ...weekly, start: weekly.end, end: weekly.start }],
    [
      "impossible start",
      { ...weekly, start: "2026-02-30T00:00:00.000Z", end: "2026-03-09T00:00:00.000Z" },
    ],
    [
      "impossible end",
      { ...weekly, start: "2026-02-23T00:00:00.000Z", end: "2026-02-30T00:00:00.000Z" },
    ],
  ] as const)("reports no use for a period that is %s", ([, currentPeriod]) =>
    Effect.gen(function* () {
      expect(yield* readWindows({ config: { currentPeriod } })).toEqual([]);
    }),
  );

  it.effect("does not invent an allowance or reset date when billing omits them", () =>
    Effect.gen(function* () {
      expect(yield* readWindows({})).toEqual([]);
      expect(yield* readWindows({ config: {} })).toEqual([]);
      expect(yield* readWindows({ config: { creditUsagePercent: 0 } })).toEqual([
        { id: "subscription", kind: "other", label: "Subscription", usedPercent: 0 },
      ]);
      expect(
        yield* readWindows({
          config: {
            creditUsagePercent: 120,
            currentPeriod: { type: "USAGE_PERIOD_TYPE_MONTHLY", end: "invalid" },
          },
        }),
      ).toEqual([{ id: "subscription", kind: "monthly", label: "Monthly", usedPercent: 100 }]);
    }),
  );
});
