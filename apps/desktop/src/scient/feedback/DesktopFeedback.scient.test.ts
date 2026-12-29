// oxlint-disable effecttsgo/node-builtin-import -- synthetic profile with a real analytics outbox and a captured upload.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { FEEDBACK_CLIENT_ID_HEADER, FeedbackReport } from "@t3tools/contracts/scient/feedback";
import { analyticsRunRef } from "@t3tools/shared/scientAnalyticsRunRef";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { onTestFinished, vi } from "vite-plus/test";

import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../../app/DesktopManagedPolicy.ts";
import * as DesktopBackendPool from "../../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopIpc from "../../ipc/DesktopIpc.ts";
import * as DesktopFeedback from "./DesktopFeedback.ts";

const { upload } = vi.hoisted(() => ({ upload: vi.fn<typeof fetch>() }));
vi.mock("electron", () => ({ app: { getLocale: () => "en" }, net: { fetch: upload } }));

const decodeReport = Schema.decodeUnknownSync(Schema.fromJsonString(FeedbackReport));
const installationId = "installation:2e176013-0e8c-4018-9db7-bea666a76995";

describe("desktop feedback identity", () => {
  it.effect.each([
    "enabled",
    "off",
    "policy",
    "missing",
    "malformed",
    "undisclosed",
    "windows",
    "wsl",
    "wsl-unavailable",
  ] as const)("sends only a disclosed, available analytics installation ID (%s)", (mode) => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "feedback-test-"));
    const analytics = NodePath.join(home, "userdata", "analytics");
    const wsl = mode === "wsl" || mode === "wsl-unavailable";
    const windows = wsl || mode === "windows";
    const wslId = "installation:96c64ef1-a871-43a4-9db7-deab384a14ff";
    let db: NodeSqlite.DatabaseSync | undefined;
    Object.defineProperty(process, "getSystemVersion", { configurable: true, value: () => "1" });
    onTestFinished(() => {
      Reflect.deleteProperty(process, "getSystemVersion");
      db?.close();
      upload.mockReset();
      NodeFS.rmSync(home, { recursive: true, force: true });
    });
    if (mode !== "missing") {
      NodeFS.mkdirSync(analytics, { recursive: true });
      db = new NodeSqlite.DatabaseSync(NodePath.join(analytics, "outbox.sqlite"));
      db.exec(
        "PRAGMA journal_mode=WAL; CREATE TABLE analytics_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      );
      const insert = db.prepare("INSERT INTO analytics_meta VALUES (?, ?)");
      insert.run("installation_id", mode === "malformed" ? "bad-id" : installationId);
      insert.run("installation_token", "never-forward-this");
      db.exec("BEGIN IMMEDIATE");
    }
    upload.mockResolvedValue(new Response(null, { status: 503 }));
    const environment = DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: home,
      platform: windows ? "win32" : "darwin",
      processArch: "arm64",
      appVersion: "1.2.3",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/missing/resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ SCIENT_NEXT_HOME: home })),
      ),
    );
    const layer = DesktopFeedback.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          environment,
          DesktopBackendPool.layerTest([
            {
              id: DesktopBackendPool.BackendInstanceId("primary"),
              currentConfig: Effect.succeedSome({
                httpBaseUrl: new URL("http://127.0.0.1:3773/"),
                bootstrap: { desktopTelemetryControlFd: wsl ? undefined : 5 },
              }),
              snapshot: Effect.succeed({ ready: true }),
            } as unknown as DesktopBackendPool.DesktopBackendInstance,
          ]),
          Layer.mock(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
            getBearerToken: Effect.succeed("test"),
          }),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              expect(request.headers.authorization).toBe("Bearer test");
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json(
                    { ids: [], installationId: wslId },
                    { status: mode === "wsl-unavailable" ? 503 : 200 },
                  ),
                ),
              );
            }),
          ),
          DesktopManagedPolicy.layerTest(
            mode === "policy"
              ? { schemaVersion: 1, organization: "Test", limits: { telemetry: false } }
              : undefined,
          ),
          DesktopIpc.layerTest({
            handle: vi.fn(),
            on: vi.fn(),
            removeHandler: vi.fn(),
            removeAllListeners: vi.fn(),
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const feedback = yield* DesktopFeedback.DesktopFeedback;
      const prepared = yield* feedback.prepare;
      const expectedId =
        mode === "wsl"
          ? wslId
          : mode === "enabled" || mode === "windows"
            ? installationId
            : undefined;
      expect(prepared.includeInstallationId).toBe(
        expectedId !== undefined || mode === "undisclosed",
      );
      expect(JSON.stringify(prepared)).not.toContain(installationId);
      const result = yield* feedback.submit({
        message: "test",
        source: "turn-error",
        screen: "chat",
        contactEmail: null,
        details: prepared.details,
        includeInstallationId: mode !== "undisclosed",
        error: { message: "Stopped" },
        failedRunId: "test-private-failed-run",
        screenshot: null,
        logs: null,
        conversation: null,
      });
      expect(result._tag).toBe("queued");
      const init = upload.mock.calls[0]?.[1];
      const headers = new Headers(init?.headers);
      expect(headers.get(FEEDBACK_CLIENT_ID_HEADER)).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const form = yield* Effect.promise(() => new Response(init?.body, { headers }).formData());
      const raw = form.get("report");
      const report = decodeReport(raw);
      expect(report.app.installationId).toBe(expectedId);
      expect(report.error?.runRef).toBe(
        expectedId ? analyticsRunRef("test-private-failed-run") : undefined,
      );
      expect(raw).not.toContain("test-private-failed-run");
      expect(raw).not.toContain("never-forward-this");
      expect(
        NodeFS.readFileSync(
          NodePath.join(home, "userdata", "feedback", "outbox", report.id, "report.json"),
          "utf8",
        ),
      ).toBe(raw);
      if (mode === "missing") expect(NodeFS.existsSync(analytics)).toBe(false);
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, {
        SCIENT_ANALYTICS_ENABLED: "true",
        ...(mode === "off" ? { DO_NOT_TRACK: "1" } : {}),
      }),
    );
  });
});
