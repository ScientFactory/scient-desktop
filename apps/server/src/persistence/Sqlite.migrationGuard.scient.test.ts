// SCIENT-OWNED: Regression tests for server-side database migration guard (fail-closed Windows
// rollback protection) and Compute/terminal automatic update readiness vetoes.
// oxlint-disable effecttsgo/node-builtin-import -- Reads migration guard JSON beside temp SQLite DB.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { canRestart } from "../scient/keepAwake/restart.ts";
import { layerFromPath } from "./Sqlite.ts";

describe("Sqlite database-migration-version.json guard", () => {
  it.effect(
    "writes incompatibleBelowVersion on migrating startup and preserves it on subsequent startups",
    () => {
      const desktopVersion = "0.6.46";
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-mig-guard-"));
      const dbPath = NodePath.join(tmpDir, "state.sqlite");
      const guardPath = NodePath.join(tmpDir, "database-migration-version.json");

      return Effect.gen(function* () {
        // 1) Initial startup runs migrations -> writes incompatibleBelowVersion = desktopVersion.
        yield* Effect.scoped(Layer.build(layerFromPath(dbPath)));
        assert.isTrue(NodeFS.existsSync(guardPath));
        const first = JSON.parse(NodeFS.readFileSync(guardPath, "utf8")) as {
          schemaVersion: number;
          writtenByAppVersion: string;
          highestAppliedMigration: number;
          incompatibleBelowVersion: string;
        };
        assert.equal(first.schemaVersion, 1);
        assert.equal(first.writtenByAppVersion, desktopVersion);
        assert.isAbove(first.highestAppliedMigration, 0);
        assert.equal(first.incompatibleBelowVersion, desktopVersion);

        // 2) Subsequent startup with NO new migrations preserves incompatibleBelowVersion!
        yield* Effect.scoped(Layer.build(layerFromPath(dbPath)));
        const second = JSON.parse(NodeFS.readFileSync(guardPath, "utf8")) as typeof first;
        assert.equal(second.incompatibleBelowVersion, desktopVersion);
        assert.equal(second.highestAppliedMigration, first.highestAppliedMigration);

        // 3) If an existing database already had no incompatible migrations (floor "0.0.0"),
        // a non-migrating startup keeps "0.0.0" so safe rollback stays proven.
        NodeFS.writeFileSync(
          guardPath,
          `${JSON.stringify({ ...second, incompatibleBelowVersion: "0.0.0" })}\n`,
          "utf8",
        );
        yield* Effect.scoped(Layer.build(layerFromPath(dbPath)));
        const third = JSON.parse(NodeFS.readFileSync(guardPath, "utf8")) as typeof first;
        assert.equal(third.incompatibleBelowVersion, "0.0.0");

        // A previous release reporting an older migration head cannot prove compatibility.
        for (const raw of [
          JSON.stringify({ ...third, highestAppliedMigration: third.highestAppliedMigration - 1 }),
          JSON.stringify({ ...third, incompatibleBelowVersion: "invalid" }),
          "{",
        ]) {
          NodeFS.writeFileSync(guardPath, raw);
          yield* Effect.scoped(Layer.build(layerFromPath(dbPath)));
          const recovered = JSON.parse(NodeFS.readFileSync(guardPath, "utf8")) as typeof first;
          assert.equal(recovered.incompatibleBelowVersion, desktopVersion);
        }
      }).pipe(
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tmpDir, { recursive: true, force: true }))),
        Effect.provide(NodeServices.layer),
        Effect.provideService(HostProcess.Environment, {
          SCIENT_DESKTOP_RELEASE_VERSION: desktopVersion,
        }),
      );
    },
  );
});

describe("automaticUpdate server restart vetoes", () => {
  const localSession = AuthSessionId.make("local-session");
  const remoteSession = AuthSessionId.make("remote-session");

  it("vetoes starting terminals, running terminal subprocesses, and active remote client leases", () => {
    assert.equal(canRestart(localSession, [], [], []), true);
    assert.equal(
      canRestart(localSession, [], [{ status: "starting", hasRunningSubprocess: false }], []),
      false,
    );
    assert.equal(
      canRestart(localSession, [], [{ status: "running", hasRunningSubprocess: true }], []),
      false,
    );
    assert.equal(
      canRestart(localSession, [], [{ status: "running", hasRunningSubprocess: false }], []),
      true,
    );
    assert.equal(
      canRestart(
        localSession,
        [],
        [],
        [{ sessionId: remoteSession, recentlyInteracted: true, visible: true, focused: false }],
      ),
      false,
    );
  });
});
