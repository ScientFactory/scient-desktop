import { WS_METHODS } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { AnalyticsService } from "./AnalyticsService.ts";
import { featureUsage } from "./FeatureUsage.ts";
import { scientFeatureUsageLayer } from "./ScientFeatureUsage.ts";
import { disabledAnalyticsService } from "./ScientAnalytics.ts";

describe("Scient feature usage", () => {
  it("names the extension an Extensions action acts on, never its address", () => {
    expect(
      featureUsage(WS_METHODS.extensionsConnectorAdd, {
        target: { type: "url", url: "https://mcp.notion.com/mcp?key=secret" },
      }),
    ).toEqual({
      feature: "extensions.connector.add",
      connectorSource: "url",
      connectorHost: "mcp.notion.com",
    });
    expect(
      featureUsage(WS_METHODS.providerPluginsAct, {
        instanceId: "codex",
        action: { type: "install", entryId: "gmail@openai-curated" },
      }),
    ).toEqual({
      feature: "providers.plugin.action",
      variant: "install",
      providerInstance: "codex",
      plugin: "gmail",
      marketplace: "openai-curated",
    });
    expect(
      featureUsage(WS_METHODS.extensionsPluginSetEnabled, {
        pluginId: "scient.zotero",
        enabled: false,
      }),
    ).toEqual({
      feature: "extensions.plugin.set_enabled",
      variant: "off",
      plugin: "scient.zotero",
    });
    // A prefixed id is named by its plugin, and a scoped package's scope is not a marketplace.
    expect(
      featureUsage(WS_METHODS.providerPluginsAct, {
        instanceId: "claudeAgent",
        action: { type: "uninstall", pluginId: "claude:user:protocols@lab-marketplace:0" },
      }),
    ).toEqual({
      feature: "providers.plugin.action",
      variant: "uninstall",
      providerInstance: "claudeAgent",
      plugin: "protocols",
      marketplace: "lab-marketplace",
    });
    expect(
      featureUsage(WS_METHODS.providerPluginsAct, {
        instanceId: "scient",
        action: { type: "install", entryId: "npm:@lab/research" },
      }),
    ).toEqual({
      feature: "providers.plugin.action",
      variant: "install",
      providerInstance: "scient",
      plugin: "@lab/research",
    });
  });

  it("records Scient's requests through T3's feature table, with closed variants only", () => {
    expect(
      featureUsage(WS_METHODS.computeStartSession, { projectId: "p", languageId: "python" }),
    ).toEqual({ feature: "compute.session.start", variant: "python" });
    expect(
      featureUsage(WS_METHODS.computeStartSession, { languageId: "/Users/someone/python" }),
    ).toEqual({ feature: "compute.session.start" });
    // Accounts actions record their own outcome once they end, never at the request too.
    expect(featureUsage(WS_METHODS.accountsPaperForSource, { sourceId: "private" })).toBe(
      undefined,
    );
    expect(
      featureUsage(WS_METHODS.providerPluginsAct, {
        instanceId: "codex",
        action: { type: "install", name: "private" },
      }),
    ).toEqual({
      feature: "providers.plugin.action",
      variant: "install",
      providerInstance: "codex",
    });
    // Reads, refreshes and subscriptions are not features someone chose.
    expect(featureUsage(WS_METHODS.computeListSessions, { projectId: "p" })).toBe(undefined);
    expect(featureUsage(WS_METHODS.accountsSnapshot, {})).toBe(undefined);
  });

  it("records podcast and transcription actions, never their status reads or chunks", () => {
    expect(
      featureUsage(WS_METHODS.projectsPodcastJob, {
        action: "start",
        narrator: { provider: "phonon", engineId: "private" },
      }),
    ).toEqual({ feature: "podcast.generate", variant: "phonon" });
    expect(featureUsage(WS_METHODS.projectsPodcastJob, { action: "start" })).toEqual({
      feature: "podcast.generate",
      variant: "staged",
    });
    expect(featureUsage(WS_METHODS.projectsPodcastJob, { action: "publish-upload" })).toEqual({
      feature: "podcast.publish",
      variant: "desktop",
    });
    expect(featureUsage(WS_METHODS.projectsPodcastJob, { action: "cancel" })).toEqual({
      feature: "podcast.cancel",
    });
    expect(featureUsage(WS_METHODS.projectsPodcastJob, { action: "status" })).toBe(undefined);
    expect(featureUsage(WS_METHODS.projectsPodcastJob, { action: "upload-local" })).toBe(undefined);
    expect(
      featureUsage(WS_METHODS.voiceManageWords, {
        action: "words-add",
        level: "project",
        word: { text: "private" },
      }),
    ).toEqual({ feature: "transcription.words", variant: "add" });
    expect(featureUsage(WS_METHODS.voiceManageWords, { action: "words-list" })).toBe(undefined);
  });

  it("records an HTTP action with its outcome, and never fails the request", async () => {
    const recorded: Array<readonly [string, Readonly<Record<string, unknown>> | undefined]> = [];
    const analytics = Layer.succeed(AnalyticsService, {
      ...disabledAnalyticsService,
      record: (event: string, properties?: Readonly<Record<string, unknown>>) =>
        Effect.sync(() => {
          recorded.push([event, properties]);
          return true;
        }),
    });
    const routes = Layer.mergeAll(
      HttpRouter.add("POST", "/api/scient/overleaf/v1/sync", HttpServerResponse.text("ok")),
      HttpRouter.add(
        "POST",
        "/api/scient/overleaf/v1/connect",
        HttpServerResponse.text("no", { status: 409 }),
      ),
      HttpRouter.add("POST", "/api/scient/overleaf/v1/status", HttpServerResponse.text("ok")),
      scientFeatureUsageLayer,
    ).pipe(Layer.provide(analytics));
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
    try {
      for (const path of ["sync", "connect", "status"]) {
        await handler(
          new Request(`http://localhost/api/scient/overleaf/v1/${path}`, { method: "POST" }),
        );
      }
    } finally {
      await dispose();
    }
    expect(recorded).toEqual([
      ["feature.used", { feature: "overleaf.sync", outcome: "ok", durationMs: expect.any(Number) }],
      [
        "feature.used",
        { feature: "overleaf.connect", outcome: "error", durationMs: expect.any(Number) },
      ],
    ]);
  });
});
