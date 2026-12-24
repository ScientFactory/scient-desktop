/**
 * Scient's skill RPCs: listing, reading and switching Scient skills on, managing the user's
 * own (personal) skills, and switching provider-native skills on or off.
 *
 * @module SkillRpcHandlers
 */
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ScientSkillManagementError } from "@t3tools/contracts/scientSkills";
import { WS_METHODS, WsServerManagementRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import type * as ProjectService from "../../project/ProjectService.ts";
import type { ProviderRegistryShape } from "../../provider/ProviderRegistry.ts";
import type { ScientRpcHandlerSubset, ScientRpcObservers } from "../ScientRpcObservers.ts";
import * as ProviderSkillManagement from "./ProviderSkillManagement.ts";
import type { ScientSkillManagementShape } from "./ScientSkillManagement.ts";

export const makeSkillRpcHandlers = ({
  observeRpcEffect,
  threadManagement,
  projectService,
  scientSkillManagement,
  providerRegistry,
}: Pick<ScientRpcObservers, "observeRpcEffect"> & {
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly projectService: ProjectService.ProjectService["Service"];
  readonly scientSkillManagement: ScientSkillManagementShape;
  readonly providerRegistry: ProviderRegistryShape;
}) => {
  // Every skill RPC carries the same trace attribute.
  const observe = <A, E, R>(method: string, effect: Effect.Effect<A, E, R>) =>
    observeRpcEffect(method, effect, { "rpc.aggregate": "skills" });
  const skillContextError = (operation: string, message: string) =>
    new ScientSkillManagementError({ operation, message });
  const projectShell = (projectId: ProjectId) =>
    projectService
      .getShell(projectId)
      .pipe(
        Effect.mapError(() =>
          skillContextError("list", "The project workspace could not be resolved."),
        ),
      );
  const resolveScientSkillProjectRoot = Effect.fn("ws.resolveScientSkillProjectRoot")(
    function* (input: {
      readonly projectId?: ProjectId | undefined;
      readonly threadId?: ThreadId | undefined;
    }) {
      if (input.threadId) {
        const thread = yield* threadManagement.getThreadShell(input.threadId).pipe(
          Effect.map((thread) => (thread === null ? Option.none() : Option.some(thread))),
          Effect.mapError(() =>
            skillContextError("list", "The thread workspace could not be resolved."),
          ),
        );
        if (Option.isNone(thread)) {
          return yield* skillContextError("list", "That thread is not available.");
        }
        if (input.projectId && thread.value.projectId !== input.projectId) {
          return yield* skillContextError(
            "list",
            "The requested thread does not belong to that project.",
          );
        }
        if (thread.value.worktreePath) return thread.value.worktreePath;
        if (thread.value.projectId) {
          const project = yield* projectShell(thread.value.projectId);
          if (Option.isSome(project)) return project.value.workspaceRoot;
        }
        return yield* skillContextError("list", "That thread has no project workspace.");
      }
      if (input.projectId) {
        const project = yield* projectShell(input.projectId);
        if (Option.isNone(project)) {
          return yield* skillContextError("list", "That project is not available.");
        }
        return project.value.workspaceRoot;
      }
      return undefined;
    },
  );
  const providerSkillManagement =
    ProviderSkillManagement.makeProviderSkillManagement(providerRegistry);
  const personal = scientSkillManagement.personal;
  return {
    [WS_METHODS.providerSkillsReadDocument]: (input) =>
      observe(WS_METHODS.providerSkillsReadDocument, providerSkillManagement.readDocument(input)),
    [WS_METHODS.providerSkillsSetEnabled]: (input) =>
      observe(WS_METHODS.providerSkillsSetEnabled, providerSkillManagement.setEnabled(input)),
    [WS_METHODS.skillsList]: (input) =>
      observe(
        WS_METHODS.skillsList,
        Effect.gen(function* () {
          const projectRoot = yield* resolveScientSkillProjectRoot(input);
          return yield* scientSkillManagement.list(projectRoot);
        }),
      ),
    [WS_METHODS.skillsReadDocument]: (input) =>
      observe(
        WS_METHODS.skillsReadDocument,
        Effect.gen(function* () {
          const projectRoot = yield* resolveScientSkillProjectRoot(input);
          return yield* scientSkillManagement.readDocument(input.releaseKey, projectRoot);
        }),
      ),
    [WS_METHODS.skillsSetProjectPreference]: (input) =>
      observe(
        WS_METHODS.skillsSetProjectPreference,
        Effect.gen(function* () {
          const projectRoot = yield* resolveScientSkillProjectRoot({
            projectId: input.projectId,
          });
          if (!projectRoot) {
            return yield* skillContextError(
              "setProjectPreference",
              "That project has no workspace.",
            );
          }
          return yield* scientSkillManagement.setProjectPreference({
            projectRoot,
            name: input.name,
            active: input.active,
            invocationPolicy: input.invocationPolicy,
          });
        }),
      ),
    [WS_METHODS.skillsSetUserActivation]: (input) =>
      observe(WS_METHODS.skillsSetUserActivation, scientSkillManagement.setUserActivation(input)),
    [WS_METHODS.skillsPersonalInspect]: (input) =>
      observe(WS_METHODS.skillsPersonalInspect, personal.inspect(input.source)),
    [WS_METHODS.skillsPersonalAdd]: (input) =>
      observe(
        WS_METHODS.skillsPersonalAdd,
        Effect.gen(function* () {
          const added = yield* personal.add(input);
          return { added: [...added], inventory: yield* scientSkillManagement.list() };
        }),
      ),
    [WS_METHODS.skillsPersonalRemove]: (input) =>
      observe(
        WS_METHODS.skillsPersonalRemove,
        personal.remove(input.name).pipe(Effect.andThen(scientSkillManagement.list())),
      ),
    [WS_METHODS.skillsPersonalUndo]: (input) =>
      observe(
        WS_METHODS.skillsPersonalUndo,
        personal.undo(input.name).pipe(Effect.andThen(scientSkillManagement.list())),
      ),
    [WS_METHODS.skillsPersonalExport]: (input) =>
      observe(WS_METHODS.skillsPersonalExport, personal.exportZip(input.name)),
    [WS_METHODS.skillsPersonalImportable]: () =>
      observe(
        WS_METHODS.skillsPersonalImportable,
        personal.importables.pipe(Effect.map((skills) => ({ skills: [...skills] }))),
      ),
  } satisfies ScientRpcHandlerSubset<
    typeof WsServerManagementRpcGroup,
    | typeof WS_METHODS.providerSkillsReadDocument
    | typeof WS_METHODS.providerSkillsSetEnabled
    | typeof WS_METHODS.skillsList
    | typeof WS_METHODS.skillsReadDocument
    | typeof WS_METHODS.skillsSetProjectPreference
    | typeof WS_METHODS.skillsSetUserActivation
    | typeof WS_METHODS.skillsPersonalInspect
    | typeof WS_METHODS.skillsPersonalAdd
    | typeof WS_METHODS.skillsPersonalRemove
    | typeof WS_METHODS.skillsPersonalUndo
    | typeof WS_METHODS.skillsPersonalExport
    | typeof WS_METHODS.skillsPersonalImportable
  >;
};
