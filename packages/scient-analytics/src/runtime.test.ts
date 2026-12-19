// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Focused worker/outbox integration tests.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { createAnalyticsRuntime, type AnalyticsRuntimeOptions } from "./runtime.ts";
import { ANALYTICS_CONTRACT_REVISION } from "./wireContract.ts";

const fixtures: string[] = [];
const servers: NodeHttp.Server[] = [];

function fixturePath(): string {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-analytics-"));
  fixtures.push(root);
  return NodePath.join(root, "outbox.sqlite");
}

function options(overrides: Partial<AnalyticsRuntimeOptions> = {}): AnalyticsRuntimeOptions {
  return {
    enabled: true,
    outboxPath: fixturePath(),
    appVersion: "0.0.32",
    buildChannel: "development",
    endpoint: "http://127.0.0.1:1/v1/events",
    // A real worker thread starts here; on a stalled CI runner that took longer than the
    // app's 3.5 s control timeout, so flush gave up before the worker was ready.
    controlTimeoutMs: 20_000,
    ...overrides,
  };
}

async function ingestionServer(): Promise<{
  readonly endpoint: string;
  readonly bodies: unknown[];
  readonly installationTokens: string[];
}> {
  const bodies: unknown[] = [];
  const installationTokens: string[] = [];
  const server = NodeHttp.createServer((request, response) => {
    installationTokens.push(String(request.headers["x-scient-installation-token"] ?? ""));
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        readonly events: ReadonlyArray<unknown>;
      };
      bodies.push(body);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ accepted: body.events.length }));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Missing test server port");
  return {
    endpoint: `http://127.0.0.1:${address.port}/v1/events`,
    bodies,
    installationTokens,
  };
}

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  for (const root of fixtures.splice(0)) {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

describe("Scient analytics background runtime", () => {
  it("creates no worker state when analytics is disabled", async () => {
    const outboxPath = fixturePath();
    const runtime = createAnalyticsRuntime(options({ enabled: false, outboxPath }));

    expect(runtime.record("server.boot.heartbeat")).toBe(false);
    expect(await runtime.flush()).toBe(0);
    await runtime.close();

    expect(NodeFS.existsSync(outboxPath)).toBe(false);
  });

  it("persists and delivers the normalized event with new fields but no paths", async () => {
    const server = await ingestionServer();
    const runtime = createAnalyticsRuntime(options({ endpoint: server.endpoint }));

    expect(
      runtime.record("provider.turn.sent", {
        provider: "codex",
        model: "gpt-6.1-luna",
        interactionMode: "plan",
        runtimeMode: "full-access",
        attachmentCount: 4,
        hasInput: true,
        serviceTier: "fast",
        projectPath: "/private/project",
        prompt: "PRIVATE-CONTENT",
      }),
    ).toBe(true);
    expect(await runtime.flush()).toBe(1);
    await runtime.close();

    const payload = server.bodies[0];
    expect(server.installationTokens).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
    expect(JSON.stringify(payload)).not.toContain("/private/project");
    expect(JSON.stringify(payload)).not.toContain("PRIVATE-CONTENT");
    expect(payload).toMatchObject({
      schema_version: 1,
      source: "desktop",
      events: [
        {
          name: "provider.turn.sent",
          privacy_level: "product",
          consent_level: "diagnostic",
          properties: {
            appVersion: "0.0.32",
            buildChannel: "development",
            provider: "codex",
            modelFamily: "openai",
            modelKey: "gpt-6.1-luna",
            interactionMode: "plan",
            runtimeMode: "full-access",
            attachmentCountBucket: "4-10",
            hasInput: true,
            serviceTier: "fast",
            contractRevision: ANALYTICS_CONTRACT_REVISION,
          },
        },
      ],
    });
  });

  it("ingests a recorded event once, keeping its id, time and release", async () => {
    const outboxPath = fixturePath();
    const runtime = createAnalyticsRuntime(
      options({ outboxPath, now: () => new Date("2026-11-16T12:00:00.000Z") }),
    );
    const recorded = {
      id: "6f1c2a9e-4b7d-4e21-9a3f-0c5d8e7b1a24",
      name: "app.update.outcome",
      occurredAt: "2026-11-16T11:00:00.000Z",
      appVersion: "0.6.29",
      buildChannel: "stable",
      properties: { step: "install", outcome: "handoff-attempted", targetVersion: "0.6.30" },
    } as const;
    try {
      expect(await runtime.ingest([recorded])).toBe(true);
      // A replay after a lost acknowledgement finds the same row.
      expect(await runtime.ingest([recorded])).toBe(true);
      expect(await runtime.pendingCount()).toBe(1);
    } finally {
      await runtime.close();
    }
    const database = new NodeSqlite.DatabaseSync(outboxPath);
    const row = database
      .prepare("SELECT id, occurred_at, privacy_level, properties_json FROM analytics_outbox")
      .get() as {
      readonly id: string;
      readonly occurred_at: string;
      readonly privacy_level: string;
      readonly properties_json: string;
    };
    database.close();
    expect(row).toMatchObject({
      id: recorded.id,
      occurred_at: recorded.occurredAt,
      privacy_level: "essential",
    });
    expect(JSON.parse(row.properties_json)).toMatchObject({
      appVersion: "0.6.29",
      step: "install",
      targetVersion: "0.6.30",
    });
  });

  it("sends startup and install timing by the hour, so its session's exact start gives no interval", async () => {
    const outboxPath = fixturePath();
    const runtime = createAnalyticsRuntime(
      options({ outboxPath, now: () => new Date("2026-11-16T12:34:56.789Z") }),
    );
    const occurredAt = "2026-11-16T11:37:12.345Z";
    const fact = { occurredAt, appVersion: "0.6.29", buildChannel: "stable" } as const;
    try {
      expect(runtime.record("app.session.started", { platform: "macos" })).toBe(true);
      expect(
        await runtime.ingest([
          {
            ...fact,
            id: "6f1c2a9e-4b7d-4e21-9a3f-0c5d8e7b1a27",
            name: "app.startup.timing",
            properties: { launchKind: "later", uiReadyBucket: "under-2s" },
          },
          {
            ...fact,
            id: "6f1c2a9e-4b7d-4e21-9a3f-0c5d8e7b1a29",
            name: "app.install.timing",
            properties: { installKind: "update", installerRunBucket: "15-30s" },
          },
          {
            ...fact,
            id: "6f1c2a9e-4b7d-4e21-9a3f-0c5d8e7b1a28",
            name: "app.update.outcome",
            properties: { step: "install", outcome: "handoff-attempted" },
          },
        ]),
      ).toBe(true);
    } finally {
      await runtime.close();
    }
    const database = new NodeSqlite.DatabaseSync(outboxPath);
    const rows = database
      .prepare("SELECT name, occurred_at FROM analytics_outbox ORDER BY name")
      .all() as unknown as ReadonlyArray<{ readonly name: string; readonly occurred_at: string }>;
    database.close();
    expect(rows).toEqual([
      { name: "app.install.timing", occurred_at: "2026-11-16T11:00:00.000Z" },
      { name: "app.session.started", occurred_at: "2026-11-16T12:34:56.789Z" },
      { name: "app.startup.timing", occurred_at: "2026-11-16T11:00:00.000Z" },
      { name: "app.update.outcome", occurred_at: occurredAt },
    ]);
  });
});
