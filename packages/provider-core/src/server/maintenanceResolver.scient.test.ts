import { expect, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ProviderLatestVersions from "./ProviderLatestVersions.ts";
import {
  homebrewApiUrl,
  resolveLatestProviderVersion,
  type ProviderMaintenanceCapabilities,
} from "./maintenanceResolver.ts";

const manualPackageTool: ProviderMaintenanceCapabilities = {
  provider: ProviderDriverKind.make("packageTool"),
  packageName: "@example/package-tool",
  update: null,
};

it("uses Homebrew's published metadata only when brew upgrade would", () => {
  const cask = { kind: "cask", name: "codex", prefix: "/opt/homebrew" } as const;
  const info = (tap: string) => JSON.stringify({ casks: [{ tap, version: "0.155.1" }] });
  expect(homebrewApiUrl(info("homebrew/cask"), cask, {})).toBe(
    "https://formulae.brew.sh/api/cask/codex.json",
  );
  expect(
    homebrewApiUrl(info("homebrew/cask"), cask, { HOMEBREW_API_DOMAIN: "https://mirror/api/" }),
  ).toBe("https://mirror/api/cask/codex.json");
  expect(homebrewApiUrl(info("someone/tap"), cask, {})).toBeUndefined();
  expect(
    homebrewApiUrl(info("homebrew/cask"), cask, { HOMEBREW_NO_INSTALL_FROM_API: "1" }),
  ).toBeUndefined();
  expect(
    homebrewApiUrl(info("homebrew/cask"), cask, { HOMEBREW_NO_AUTO_UPDATE: "1" }),
  ).toBeUndefined();
  const formula = { kind: "formula", name: "claude-code", prefix: "/opt/homebrew" } as const;
  expect(
    homebrewApiUrl(
      JSON.stringify({ formulae: [{ tap: "homebrew/core", versions: { stable: "2.1.5" } }] }),
      formula,
      {},
    ),
  ).toBe("https://formulae.brew.sh/api/formula/claude-code.json");
});

it.effect("prefers Homebrew's published version over the stale local brew metadata", () =>
  resolveLatestProviderVersion({
    ...manualPackageTool,
    latestVersion: "0.155.1",
    homebrewApiUrl: "https://formulae.brew.sh/api/cask/codex.json",
  }).pipe(
    Effect.provide(ProviderLatestVersions.layer),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ version: "0.157.1" }), { status: 200 }),
          ),
        ),
      ),
    ),
    Effect.map((version) => {
      expect(version).toBe("0.157.1");
    }),
  ),
);

it.effect("falls back to brew info when Homebrew's API is unreachable", () =>
  resolveLatestProviderVersion({
    ...manualPackageTool,
    latestVersion: "0.155.1",
    homebrewApiUrl: "https://formulae.brew.sh/api/cask/codex.json",
  }).pipe(
    Effect.provide(ProviderLatestVersions.layer),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 503 }))),
      ),
    ),
    Effect.map((version) => {
      expect(version).toBe("0.155.1");
    }),
  ),
);
