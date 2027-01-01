import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../../../config.ts";
import { ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { ScientificRunServices } from "../../analysis/ScientificRunServices.ts";
import { layerRoutes } from "./AgentShellPython.ts";
import { agentShellLayout } from "./agentShellFiles.ts";

type Inspect = (cwd: string | null, refresh: boolean) => Effect.Effect<string | null>;

const withRoutes = <A, E>(
  workspaceRoot: string,
  inspect: Inspect,
  body: Effect.Effect<
    A,
    E,
    FileSystem.FileSystem | ServerConfig.ServerConfig | ServerSettings.ServerSettingsService
  >,
) => {
  const services = {
    computeGateway: {
      inspectRuntimes: (request: { readonly cwd: string | null; readonly refresh: boolean }) =>
        inspect(request.cwd, request.refresh).pipe(
          Effect.map((executable) => ({
            languages: [{ descriptor: { languageId: "python" }, selection: { executable } }],
          })),
        ),
    },
  } as unknown as ScientificRunServices["Service"];
  const projects = {
    listShells: () => Effect.succeed([{ id: "project-1", workspaceRoot }]),
  } as unknown as ProjectStoreV2["Service"];
  return body.pipe(
    Effect.provide(
      layerRoutes.pipe(
        Layer.provide(Layer.succeed(ScientificRunServices, services)),
        Layer.provide(Layer.succeed(ProjectStoreV2, projects)),
        Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
        Layer.provideMerge(
          ServerSettings.layerTest({
            scientificComputing: { schemaVersion: 1, languages: {}, agentShellPython: true },
          }),
        ),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "agent-shell-routes-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );
};

const state = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const layout = agentShellLayout((yield* ServerConfig.ServerConfig).computeDir);
  const read = (file: string) =>
    fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));
  const routes = yield* read(layout.routes);
  return {
    bootstrap: yield* read(layout.bootstrap),
    routes: routes === undefined ? undefined : JSON.parse(routes),
  };
});

/** Waits for the files the layer writes in the background. */
const until = (reached: (now: Effect.Success<typeof state>) => boolean) =>
  state.pipe(Effect.repeat({ until: reached }), Effect.timeout("5 seconds"));

const turnOff = Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
  settings.updateSettings({ scientificComputing: { agentShellPython: false } }),
);

/** A project folder, registered through a link where the host allows one, and where it really is. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const real = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "agent-shell-" }));
  const link = `${real}-link`;
  const linked = yield* fs.symlink(real, link).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!linked) return { real, registered: real };
  yield* Effect.addFinalizer(() => fs.remove(link).pipe(Effect.ignore));
  return { real, registered: link };
}).pipe(Effect.provide(NodeServices.layer));

describe("agent shell routes", () => {
  it.live("writes Compute's current choices, then steps aside when turned off", () =>
    Effect.gen(function* () {
      const refreshes: Array<boolean> = [];
      const { real, registered } = yield* project;
      yield* withRoutes(
        registered,
        (cwd, refresh) => {
          refreshes.push(refresh);
          return Effect.succeed(cwd === null ? "/usr/bin/python3" : "/chosen/python");
        },
        Effect.gen(function* () {
          const on = yield* until((now) => now.bootstrap !== undefined);
          expect(on.bootstrap).toBe("/usr/bin/python3");
          expect(on.routes).toMatchObject({
            enabled: true,
            default: { python: "/usr/bin/python3" },
            projects: [{ root: real, python: "/chosen/python" }],
          });
          // An answer from Compute's last look would miss a new .venv.
          expect(refreshes).not.toContain(false);

          yield* turnOff;
          const off = yield* until((now) => now.routes?.enabled === false);
          expect(off.bootstrap).toBeUndefined();
        }),
      );
    }),
  );

  it.live("steps aside in a project whose folder is gone", () =>
    withRoutes(
      "/nowhere/agent-shell",
      () => Effect.succeed("/usr/bin/python3"),
      Effect.gen(function* () {
        const on = yield* until((now) => now.bootstrap !== undefined);
        expect(on.routes.projects).toMatchObject([{ root: "/nowhere/agent-shell", python: null }]);
      }),
    ),
  );

  it.live("turns off while a project folder is not answering, and stays off", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<void>();
      const { registered } = yield* project;
      yield* withRoutes(
        registered,
        (cwd) =>
          cwd === null
            ? Effect.succeed("/usr/bin/python3")
            : Deferred.succeed(asked, undefined).pipe(
                Effect.andThen(Deferred.await(answer)),
                Effect.as("/chosen/python"),
              ),
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const layout = agentShellLayout((yield* ServerConfig.ServerConfig).computeDir);
          yield* Deferred.await(asked);
          // As left by the refresh before this one.
          yield* fs.writeFileString(layout.bootstrap, "/usr/bin/python3");
          yield* turnOff;
          yield* until((now) => now.bootstrap === undefined && now.routes?.enabled === false);
          yield* Deferred.succeed(answer, undefined);
          // The refresh that was waiting must not publish what it found, even briefly.
          const published = yield* state.pipe(
            Effect.repeat({
              until: (now) => now.bootstrap !== undefined || now.routes?.enabled === true,
            }),
            Effect.timeoutOption("300 millis"),
          );
          expect(Option.isNone(published)).toBe(true);
        }),
      );
    }),
  );
});
