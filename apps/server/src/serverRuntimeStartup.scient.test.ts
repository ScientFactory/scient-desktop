import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ProjectSnapshot } from "@t3tools/contracts/project";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import { CLOUD_LINKED_USER_ID } from "./cloud/config.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import * as AnalyticsService from "./telemetry/AnalyticsService.ts";
import { makeTestAnalytics } from "../testkit/AnalyticsFixtures.ts";

// Analytics names an account owner only by a hash, and never by a provider's own account file.
it.effect("startup heartbeat reports thread and project counts and hashed account owners", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const homeDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "scient-heartbeat-" });
    // Provider account files are not owners; only the linked Connect account is.
    yield* fs.writeFileString(
      `${homeDirectory}/.claude.json`,
      '{"userID":"machine","oauthAccount":{"accountUuid":"claude-person"}}',
    );
    const events: Array<{ name: string; properties: unknown }> = [];
    const owners: Array<{ owners: unknown; observedBy: string }> = [];

    yield* ServerRuntimeStartup.recordStartupHeartbeat.pipe(
      Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
      Effect.provideService(AnalyticsService.AnalyticsService, {
        ...makeTestAnalytics(),
        recordOwners: (recorded, observedBy) =>
          Effect.sync(() => {
            owners.push({ owners: recorded, observedBy });
          }),
        record: (name, properties) =>
          Effect.sync(() => {
            events.push({ name, properties });
            return true;
          }),
      }),
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProjectService.ProjectService)({
            snapshot: Effect.succeed({
              projects: [{ id: "one" }, { id: "two" }],
            } as unknown as ProjectSnapshot),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            countThreads: () => Effect.succeed(84),
          }),
          Layer.mock(ServerSecretStore.ServerSecretStore)({
            get: (name) =>
              name === CLOUD_LINKED_USER_ID
                ? Effect.succeedSome(new TextEncoder().encode("connect-person"))
                : Effect.succeedNone,
          }),
        ),
      ),
    );

    assert.deepStrictEqual(events, [
      { name: "server.boot.heartbeat", properties: { threadCount: 84, projectCount: 2 } },
    ]);
    assert.deepStrictEqual(owners, [
      {
        owners: [{ source: "connect", ownerId: hashTelemetryId("connect-person") }],
        observedBy: "server",
      },
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
