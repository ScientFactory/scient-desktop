import { EnvironmentId } from "@t3tools/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import {
  accountBrowserUiEvent,
  credentialRepairEvent,
  observeCredentialRepair,
  type CredentialRepairPrompt,
} from "./accountBrowserAnalytics";

const state = vi.hoisted(() => ({
  /** The consent context in force now; undefined while nothing may be collected. */
  context: "consent-a" as string | undefined,
  sent: [] as Array<{ context: string; event: { name: string; properties: object } }>,
}));
vi.mock("./client", () => ({
  scientAnalyticsProductContext: () => state.context,
  recordScientAnalyticsInContext: (
    _environmentId: string,
    context: string,
    event: { name: string; properties: object },
  ) => void state.sent.push({ context, event }),
}));

const environmentId = EnvironmentId.make("synthetic");
const T0 = Date.parse("2026-12-01T00:00:00Z");
const prompt: CredentialRepairPrompt = {
  surface: "needs_you",
  credentialKind: "website",
  site: "https://person:secret@Library.Example.org:8443/login?next=/me#top",
  brokenSince: new Date(T0 - 90 * 60_000).toISOString(),
};

beforeEach(() => {
  state.context = "consent-a";
  state.sent = [];
});

it("sends a repair with the site's host only and the time since it broke", () => {
  expect(credentialRepairEvent(prompt, "reconnect", "ok", T0)).toEqual({
    surface: "needs_you",
    action: "reconnect",
    credentialKind: "website",
    site: "library.example.org",
    outcome: "ok",
    sinceBrokeMs: 90 * 60_000,
  });
  for (const [site, host] of [
    ["http://8.8.8.8/admin?token=x", "ip"],
    ["http://localhost:3000/callback", "local"],
    ["file:///Users/person/secret.html", "file"],
    ["library.example.org", "library.example.org"],
  ] as const)
    expect(credentialRepairEvent({ ...prompt, site }, "opened", undefined, T0).site).toBe(host);
  // Nothing known about when it broke, no outcome yet: neither is sent.
  const opened = credentialRepairEvent(
    { surface: "composer", credentialKind: "provider", credentialOwner: "codex" },
    "opened",
    undefined,
    T0,
  );
  expect(opened).toEqual({
    surface: "composer",
    action: "opened",
    credentialKind: "provider",
    credentialOwner: "codex",
  });
});

it("sends credential events under their own name and the rest as feature.used", () => {
  expect(
    accountBrowserUiEvent(
      "credential.repair",
      { surface: "accounts", action: "dismissed", credentialKind: "connector" },
      "macos",
    ),
  ).toEqual({
    name: "credential.repair",
    properties: { surface: "accounts", action: "dismissed", credentialKind: "connector" },
  });
  expect(
    accountBrowserUiEvent(
      "accounts.google_copy.checked",
      { variant: "main_copy", outcome: "valid", site: "google.com" },
      "windows",
    ),
  ).toEqual({
    name: "feature.used",
    properties: {
      variant: "main_copy",
      outcome: "valid",
      site: "google.com",
      feature: "accounts.google_copy.checked",
      browserPlatform: "windows",
    },
  });
});

it("records one repair per action when it settles, under the consent it began in", async () => {
  vi.useFakeTimers({ now: T0 });
  using _clock = { [Symbol.dispose]: () => void vi.useRealTimers() };
  const settle = Promise.withResolvers<boolean>();
  const running = observeCredentialRepair(
    environmentId,
    prompt,
    "reconnect",
    () => settle.promise,
    (started) => (started ? "ok" : "error"),
  );
  // Consent changed while the sign-in was opening: the event keeps the context it began in.
  state.context = "consent-b";
  vi.setSystemTime(T0 + 60_000);
  settle.resolve(false);
  expect(await running).toBe(false);
  expect(state.sent).toEqual([
    {
      context: "consent-a",
      event: {
        name: "credential.repair",
        properties: expect.objectContaining({ outcome: "error", sinceBrokeMs: 90 * 60_000 }),
      },
    },
  ]);
  // A failed action is recorded as an error and fails as before.
  const failure = new Error("synthetic");
  await expect(
    observeCredentialRepair(
      environmentId,
      prompt,
      "dismissed",
      () => Promise.reject(failure),
      () => "ok",
    ),
  ).rejects.toBe(failure);
  expect(state.sent.map(({ event }) => event.properties)).toEqual([
    expect.objectContaining({ action: "reconnect", outcome: "error" }),
    expect.objectContaining({ action: "dismissed", outcome: "error" }),
  ]);
  // Begun while nothing may be collected: nothing is sent, even once it may be.
  state.context = undefined;
  const late = Promise.withResolvers<boolean>();
  const unobserved = observeCredentialRepair(
    environmentId,
    prompt,
    "reconnect",
    () => late.promise,
    () => "ok",
  );
  state.context = "consent-c";
  late.resolve(true);
  await unobserved;
  expect(state.sent).toHaveLength(2);
});
