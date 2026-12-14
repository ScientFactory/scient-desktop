import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { scriptedDroid } from "./testUtils/scriptedDroid.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { DroidSettings, ProviderDriverKind } from "@t3tools/contracts";
import { applyAutomaticModelDefaults, resolveAutomaticModel } from "@t3tools/shared/model";
import { AcpRequestError } from "effect-acp/errors";
import type { DroidAcpRuntime, DroidAcpRuntimeFactory } from "./acp/DroidAcpSupport.ts";

import {
  buildInitialDroidProviderSnapshot,
  checkDroidProviderStatusWithCapabilities,
  isDroidAuthenticationRequiredError,
} from "./DroidProvider.ts";

const decodeDroidSettings = Schema.decodeSync(DroidSettings);
const DROID = ProviderDriverKind.make("droid");

const modelCatalog = [
  { value: "native-model", name: "Native model" },
  { value: "custom:personal-model", name: "Personal BYOK" },
  { value: "custom:scient-fixture", name: "Scient BYOK" },
];

// Only the ACP boundary is simulated: exercise the real status probe, catalog
// mapping without accounts or inference requests.
const catalogRuntime = (
  catalog = modelCatalog,
  failSelection: boolean | AcpRequestError = false,
  current = "native-model",
  onLaterModel?: Effect.Effect<void, AcpRequestError>,
) => {
  let currentValue = current;
  const selections: string[] = [];
  const assessed: string[] = [];
  const options = () => [
    {
      id: "model",
      name: "Model",
      category: "model" as const,
      type: "select" as const,
      currentValue,
      options: catalog,
    },
  ];
  const initializeResult = { protocolVersion: 1, agentCapabilities: {} };
  const runtime = {
    initialize: () => Effect.succeed(initializeResult),
    start: () =>
      Effect.succeed({
        sessionId: "fixture",
        initializeResult,
        sessionSetupResult: { sessionId: "fixture", configOptions: options() },
      }),
    getConfigOptions: Effect.sync(options),
    assessModelConnections: (models: ReadonlyArray<{ slug: string }>) => {
      assessed.push(...models.map((model) => model.slug));
      return [];
    },
    setModel: (slug: string) =>
      Effect.gen(function* () {
        selections.push(slug);
        if (failSelection && slug === "custom:personal-model")
          return yield* failSelection === true
            ? new AcpRequestError({ code: -32602, errorMessage: "Ladder unavailable" })
            : failSelection;
        if (slug === "custom:scient-fixture" && onLaterModel) yield* onLaterModel;
        currentValue = slug;
      }),
  } as unknown as DroidAcpRuntime;
  return {
    makeRuntime: (() => Effect.succeed(runtime)) satisfies DroidAcpRuntimeFactory,
    selections,
    assessed,
  };
};

const versionOnlyDroid = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-droid-catalog-" });
  const binaryPath = path.join(dir, "droid");
  yield* fs.writeFileString(binaryPath, '#!/bin/sh\nprintf "droid-cli 0.0.99\\n"\n');
  yield* fs.chmod(binaryPath, 0o755);
  return binaryPath;
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Droid catalog ownership", (it) => {
  it.effect("keeps native and Scient BYOK discovery distinct from legacy custom entries", () =>
    Effect.gen(function* () {
      const binaryPath = yield* versionOnlyDroid;
      const fixture = catalogRuntime();
      const { snapshot } = yield* checkDroidProviderStatusWithCapabilities(
        decodeDroidSettings({
          enabled: true,
          binaryPath,
          customModels: ["custom:scient-fixture", "manual-only"],
        }),
        {},
        fixture.makeRuntime,
      );
      expect(snapshot.status).toBe("ready");
      expect(snapshot.models.map(({ slug, isCustom }) => ({ slug, isCustom }))).toEqual(
        modelCatalog.map(({ value }) => ({ slug: value, isCustom: false })),
      );
      expect(snapshot.models[2]?.name).toBe("Scient BYOK");
      const pending = yield* buildInitialDroidProviderSnapshot(
        decodeDroidSettings({ customModels: ["manual-only"] }),
      );
      expect(pending.models[0]?.isCustom).toBe(true);
      expect(snapshot.models.slice(0, 3).every((model) => model.capabilities !== null)).toBe(true);
      expect(fixture.selections.at(-1)).toBe("native-model");
    }).pipe(Effect.scoped),
  );

  it.effect("retains the entire discovered catalog when a model's ladder cannot be read", () =>
    Effect.gen(function* () {
      const fixture = catalogRuntime(modelCatalog, true);
      const { snapshot } = yield* checkDroidProviderStatusWithCapabilities(
        decodeDroidSettings({ enabled: true, binaryPath: yield* versionOnlyDroid }),
        {},
        fixture.makeRuntime,
      );
      expect(snapshot.models.map((model) => model.slug)).toEqual(
        modelCatalog.map((model) => model.value),
      );
      expect(snapshot.models.every((model) => !model.isCustom)).toBe(true);
      expect(snapshot.models[1]?.capabilities).toBeNull();
      expect(fixture.selections.at(-1)).toBe("native-model");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "an opt-in refusal excludes only the named model and keeps later reasoning options",
    () =>
      Effect.gen(function* () {
        const binaryPath = yield* versionOnlyDroid;
        for (const value of ["custom:personal-model", "another-model"]) {
          const fixture = catalogRuntime(
            modelCatalog,
            new AcpRequestError({
              code: -32602,
              errorMessage: "Invalid params: Requires explicit organization opt-in",
              data: { configId: "model", value },
            }),
          );
          const { snapshot } = yield* checkDroidProviderStatusWithCapabilities(
            decodeDroidSettings({ enabled: true, binaryPath }),
            {},
            fixture.makeRuntime,
          );
          const exact = value === "custom:personal-model";
          expect(snapshot.models.map((model) => model.slug)).toEqual(
            exact
              ? ["native-model", "custom:scient-fixture"]
              : modelCatalog.map((entry) => entry.value),
          );
          expect(snapshot.models.at(-1)?.capabilities !== null).toBe(exact);
          expect(fixture.selections.includes("custom:scient-fixture")).toBe(exact);
          expect(fixture.selections.at(-1)).toBe("native-model");
        }
      }).pipe(Effect.scoped),
  );

  it.effect("continues on the same ACP session after a model opt-in refusal", () =>
    Effect.gen(function* () {
      const droid = yield* scriptedDroid(`
        if (process.argv.includes("--version")) {
          console.log("droid-cli 1.33.0");
          process.exit(0);
        }
        configError = ({configId, value}) => value === "custom:scient-fixture"
          ? { code: -32602, message: "Requires explicit organization opt-in for this model.", data: { configId, value } }
          : undefined;
      `);
      const { snapshot } = yield* checkDroidProviderStatusWithCapabilities(
        decodeDroidSettings({ enabled: true, binaryPath: droid.binaryPath }),
        {},
      );
      const requests = yield* droid.readLog();
      expect(requests.filter((r) => r.method === "session/new")).toHaveLength(1);
      expect(
        requests.filter((r) => r.method === "session/set_config_option").map((r) => r.params),
      ).toEqual([
        { sessionId: "scripted", configId: "model", value: "custom:scient-fixture" },
        { sessionId: "scripted", configId: "model", value: "droid-other" },
        { sessionId: "scripted", configId: "model", value: "droid-native" },
      ]);
      expect(snapshot.models.map((model) => model.slug)).toEqual(["droid-native", "droid-other"]);
      expect(snapshot.models[1]?.capabilities).not.toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("retains a confirmed refusal when a later selection times out or fails", () =>
    Effect.gen(function* () {
      const binaryPath = yield* versionOnlyDroid;
      for (const timeout of [true, false]) {
        const entered = yield* Deferred.make<void>();
        const fixture = catalogRuntime(
          modelCatalog,
          new AcpRequestError({
            code: -32602,
            errorMessage: "Invalid params: Requires explicit organization opt-in",
            data: { configId: "model", value: "custom:personal-model" },
          }),
          "native-model",
          timeout
            ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.fail(
                new AcpRequestError({
                  code: -32602,
                  errorMessage: "Cannot check organization opt-in",
                  data: { configId: "model", value: "custom:scient-fixture" },
                }),
              ),
        );
        const probe = yield* Effect.forkChild(
          checkDroidProviderStatusWithCapabilities(
            decodeDroidSettings({ enabled: true, binaryPath }),
            {},
            fixture.makeRuntime,
          ),
        );
        if (timeout) {
          yield* Deferred.await(entered);
          yield* TestClock.adjust("8 seconds");
        }
        const { snapshot } = yield* Fiber.join(probe);
        expect(snapshot.models.map((model) => model.slug)).toEqual([
          "native-model",
          "custom:scient-fixture",
        ]);
        expect(fixture.assessed).toEqual(snapshot.models.map((model) => model.slug));
        expect(snapshot.models[1]?.capabilities).toBeNull();
        expect(fixture.selections.at(-1)).toBe("native-model");
      }
    }).pipe(Effect.scoped),
  );

  it.effect(
    "marks the model Droid starts a session with as the default, not the first listed",
    () =>
      Effect.gen(function* () {
        const catalog = [
          { value: "claude-fable-5.1", name: "Fable" },
          { value: "gpt-6-sol", name: "Sol" },
          { value: "custom:scient-fixture", name: "Scient BYOK" },
        ];
        const fixture = catalogRuntime(catalog, false, "gpt-6-sol");
        const { snapshot } = yield* checkDroidProviderStatusWithCapabilities(
          decodeDroidSettings({ enabled: true, binaryPath: yield* versionOnlyDroid }),
          {},
          fixture.makeRuntime,
        );
        expect(
          snapshot.models.filter((model) => model.isDefault).map((model) => model.slug),
        ).toEqual(["gpt-6-sol"]);
        // The shared policy every client uses starts new threads on it, and
        // the registry publishes the same flag unchanged.
        expect(resolveAutomaticModel(DROID, snapshot.models)).toBe("gpt-6-sol");
        expect(
          applyAutomaticModelDefaults(DROID, snapshot.models)
            .filter((model) => model.isDefault)
            .map((model) => model.slug),
        ).toEqual(["gpt-6-sol"]);
        // The discovery walk restores Droid's own selection.
        expect(fixture.selections.at(-1)).toBe("gpt-6-sol");
      }).pipe(Effect.scoped),
  );

  it.effect("a fresh discovery removes detached models and uses current names", () =>
    Effect.gen(function* () {
      const settings = decodeDroidSettings({ enabled: true, binaryPath: yield* versionOnlyDroid });
      const before = yield* checkDroidProviderStatusWithCapabilities(
        settings,
        {},
        catalogRuntime().makeRuntime,
      );
      const next = modelCatalog
        .slice(0, 2)
        .map((model) => ({ ...model, name: `${model.name} updated` }));
      const after = yield* checkDroidProviderStatusWithCapabilities(
        settings,
        {},
        catalogRuntime(next).makeRuntime,
      );
      expect(before.snapshot.models).toHaveLength(3);
      expect(after.snapshot.models.map((model) => model.slug)).toEqual(
        next.map((model) => model.value),
      );
      expect(after.snapshot.models[1]?.name).toBe("Personal BYOK updated");
    }).pipe(Effect.scoped),
  );
});
describe("buildInitialDroidProviderSnapshot", () => {
  it.effect("returns a disabled snapshot by default — Droid is opt-in", () =>
    Effect.gen(function* () {
      const snapshot = yield* buildInitialDroidProviderSnapshot(decodeDroidSettings({}));
      expect(snapshot.enabled).toBe(false);
      expect(snapshot.status).toBe("disabled");
    }),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("checkDroidProviderStatus", (it) => {
  it.effect("reports an installed CLI as unhealthy when --version exits non-zero", () =>
    Effect.gen(function* () {
      const secretStderr = "broken droid install: secret-token-value";
      const snapshot = yield* Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-droid-version-" });
          const droidPath = path.join(dir, "droid");
          yield* fs.writeFileString(
            droidPath,
            ["#!/bin/sh", `printf "%s\\n" "${secretStderr}" >&2`, "exit 2", ""].join("\n"),
          );
          yield* fs.chmod(droidPath, 0o755);

          return (yield* checkDroidProviderStatusWithCapabilities(
            decodeDroidSettings({ enabled: true, binaryPath: droidPath }),
          )).snapshot;
        }),
      );

      expect(snapshot.enabled).toBe(true);
      expect(snapshot.installed).toBe(true);
      expect(snapshot.status).toBe("error");
      expect(snapshot.message).toBe("Droid CLI is installed but failed to run.");
      // CLI stderr must never leak into the user-facing snapshot message.
      expect(snapshot.message).not.toContain(secretStderr);
    }),
  );

  it.effect("says why ACP startup failed, without the process's own output", () =>
    Effect.gen(function* () {
      const secretStderr = "fatal: secret-token-value";
      const exited = yield* Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-droid-acp-exit-" });
          const droidPath = path.join(dir, "droid");
          yield* fs.writeFileString(
            droidPath,
            [
              "#!/bin/sh",
              'if [ "$1" = "--version" ]; then printf "0.230.0\\n"; exit 0; fi',
              `printf "%s\\n" "${secretStderr}" >&2`,
              "exit 3",
              "",
            ].join("\n"),
          );
          yield* fs.chmod(droidPath, 0o755);
          return (yield* checkDroidProviderStatusWithCapabilities(
            decodeDroidSettings({ enabled: true, binaryPath: droidPath }),
          )).snapshot;
        }),
      );
      expect(exited.status).toBe("error");
      expect(exited.message).toBe(
        "Droid CLI is installed but ACP startup failed: Droid exited with code 3 before it was ready.",
      );
      expect(exited.message).not.toContain(secretStderr);

      // Droid's own answer to a startup request is the reason.
      const refused = yield* Effect.scoped(
        Effect.gen(function* () {
          const initializeResult = { protocolVersion: 1, agentCapabilities: {} };
          const runtime = {
            initialize: () => Effect.succeed(initializeResult),
            start: () =>
              Effect.fail(
                new AcpRequestError({
                  code: -32603,
                  errorMessage:
                    "Invalid settings: hooks must be an object (key fk-live-0123456789abcdef, token gateway-token-0123456789)\nat loadSettings",
                }),
              ),
          } as unknown as DroidAcpRuntime;
          return yield* checkDroidProviderStatusWithCapabilities(
            decodeDroidSettings({ enabled: true, binaryPath: yield* versionOnlyDroid }),
            { FACTORY_API_KEY: "fk-live-0123456789abcdef" },
            () => Effect.succeed(runtime),
            process.cwd(),
            ["gateway-token-0123456789"],
          );
        }),
      );
      expect(refused.snapshot.status).toBe("error");
      // Droid's answer, without the instance's credentials it repeated.
      expect(refused.snapshot.message).toBe(
        'Droid CLI is installed but ACP startup failed: Droid answered "Invalid settings: hooks must be an object (key [redacted], token [redacted])".',
      );
      expect(refused.snapshot.auth.status).toBe("unknown");
    }),
  );
});

describe("isDroidAuthenticationRequiredError", () => {
  it("matches the scoped authentication-required signal", () => {
    // The exact wire failure observed from `@factory/cli` on session/new.
    assert.isTrue(
      isDroidAuthenticationRequiredError({
        code: -32000,
        errorMessage: "Authentication required. Please log in.",
      }),
    );
    assert.isTrue(isDroidAuthenticationRequiredError(new Error("authentication required")));
  });

  it("rejects generic -32000 server errors and unrelated failures", () => {
    // -32000 is a generic server-error range: code alone is not an auth
    // signal (regression guard for the original over-broad classifier).
    assert.isFalse(
      isDroidAuthenticationRequiredError({ code: -32000, errorMessage: "internal error" }),
    );
    assert.isFalse(isDroidAuthenticationRequiredError({ code: -32602 }));
    assert.isFalse(isDroidAuthenticationRequiredError(new Error("spawn ENOENT")));
    assert.isFalse(isDroidAuthenticationRequiredError(undefined));
  });
});
