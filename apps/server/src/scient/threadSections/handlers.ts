import {
  OrchestratorMcpFailure,
  type ProjectId,
  type ServerSettings,
  type ThreadId,
  ThreadSectionId,
  type ThreadSectionsPrecondition,
  threadSectionCatalogsEqual,
} from "@t3tools/contracts";
import {
  GENERAL_SECTION_GROUP_ID,
  catalogWithCreatedSection,
  catalogWithOccupiedSection,
  catalogWithRenamedSection,
  catalogWithRestoredSection,
  catalogWithoutSection,
  layoutFromGroupOrder,
  readThreadSections,
  sectionLayoutOrder,
  type RemovedSection,
  type SectionLayout,
} from "@t3tools/shared/threadSectionCatalog";
import * as Cache from "effect/Cache";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { assertNotLinked } from "../../mcp/linkOrigin.ts";
import {
  dispatchFailure,
  newCommandId,
  readCaller,
  type Caller,
  unavailable,
} from "../../mcp/threadAccess.ts";
import * as Project from "../../project/ProjectService.ts";
import * as ServerSettingsService from "../../serverSettings.ts";
import { catalogMembership } from "./catalogMembership.ts";
import { SectionFilingProject } from "./settingsGate.ts";
import { ThreadSectionsToolkit } from "./tools.ts";

const general = ThreadSectionId.make(GENERAL_SECTION_GROUP_ID);
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const sectionMissing = () =>
  invalid("That section no longer exists. List sections and choose a current sectionId.");

const projectScope = Effect.fn("ThreadSections.projectScope")(function* (
  { caller }: Caller,
  projectId: ProjectId | undefined,
) {
  if (caller !== undefined) {
    if (projectId !== undefined && projectId !== caller.projectId) {
      return yield* invalid("The project was not found.");
    }
    return caller.projectId;
  }
  if (projectId !== undefined) {
    const projects = yield* Project.ProjectService;
    const project = yield* projects.getShell(projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) return yield* invalid("The project was not found.");
  }
  return projectId ?? null;
});

const saveLayout = Effect.fn("ThreadSections.saveLayout")(function* <E, R>(
  write: (
    patch: ThreadSectionsPrecondition & {
      readonly threadSectionsExpected: ThreadSectionsPrecondition;
    },
  ) => Effect.Effect<ServerSettings, E, R>,
  current: ThreadSectionsPrecondition,
  layout: SectionLayout,
) {
  const saved = yield* write({
    threadSections: layout.catalog,
    threadSectionsGeneralIndex: layout.generalIndex,
    threadSectionsExpected: current,
  });
  if (
    saved.threadSectionsGeneralIndex !== layout.generalIndex ||
    !threadSectionCatalogsEqual(saved.threadSections, layout.catalog) ||
    layout.catalog.some((wanted, index) =>
      wanted.createdInProjects?.some(
        (ref) =>
          !saved.threadSections[index]?.createdInProjects?.some(
            (savedRef) =>
              savedRef.environmentId === ref.environmentId && savedRef.projectId === ref.projectId,
          ),
      ),
    )
  ) {
    return yield* invalid(
      "The section catalog changed while this request ran. List sections and retry.",
    );
  }
});

interface Undo {
  readonly owner: string;
  readonly removed: RemovedSection;
  readonly orderedIds: readonly string[];
}

/** Restore beside a surviving neighbor without undoing any later reorder. */
function restoreLayout(current: ThreadSectionsPrecondition, undo: Undo): SectionLayout {
  const catalog = readThreadSections(current.threadSections);
  const order = sectionLayoutOrder(catalog, current.threadSectionsGeneralIndex);
  const id = undo.removed.section.id;
  const oldIndex = undo.orderedIds.indexOf(id);
  const next = undo.orderedIds.slice(oldIndex + 1).find((candidate) => order.includes(candidate));
  const previous = undo.orderedIds
    .slice(0, oldIndex)
    .findLast((candidate) => order.includes(candidate));
  const index =
    next !== undefined
      ? order.indexOf(next)
      : previous !== undefined
        ? order.indexOf(previous) + 1
        : order.length;
  const generalIndex = order.indexOf(general);
  return catalogWithRestoredSection(catalog, {
    ...undo.removed,
    index: index > generalIndex ? index - 1 : index,
    generalIndex: generalIndex + (index <= generalIndex ? 1 : 0),
  });
}

const moveTargetFailure = (threadId: ThreadId) =>
  new OrchestratorMcpFailure({
    code: "thread_not_found",
    message: `Thread ${threadId} was not found in the allowed project and environment.`,
  });

export const layer = McpToolAccess.toLayer(
  ThreadSectionsToolkit,
  Effect.gen(function* () {
    const undoReceipts = yield* Cache.make<string, Undo>({
      capacity: 256,
      timeToLive: "10 minutes",
      lookup: () => Effect.die("Undo receipts are only created by a successful deletion."),
    });
    return {
      scient_thread_sections_list: McpToolAccess.reads(
        Effect.fnUntraced(function* (input) {
          const context = yield* readCaller();
          yield* assertNotLinked(
            context,
            "list this environment's section catalog and project usage",
          );
          const projectId = yield* projectScope(context, input.projectId);
          const { environmentId } = context.scope;
          const settings = yield* ServerSettingsService.ServerSettingsService;
          return yield* settings
            .withThreadSectionCatalog(
              Effect.fnUntraced(function* ({ read }) {
                const current = yield* read;
                const catalog = readThreadSections(current.threadSections);
                const ids = new Set(catalog.map(({ id }) => id));
                const threads = yield* context.threads
                  .listActiveShellIndex()
                  .pipe(Effect.mapError(unavailable));
                const membersOf = catalogMembership(environmentId, ids, threads);
                const byId = new Map(catalog.map((section) => [section.id as string, section]));
                return {
                  environmentId,
                  projectId,
                  sections: sectionLayoutOrder(catalog, current.threadSectionsGeneralIndex).map(
                    (id, order) => {
                      const section = byId.get(id);
                      const membership = membersOf(id);
                      return {
                        sectionId: section?.id ?? general,
                        name: section?.name ?? "General",
                        order,
                        createdInProjects: section?.createdInProjects ?? [],
                        activeCount: membership.reduce((sum, entry) => sum + entry.activeCount, 0),
                        settledCount: membership.reduce(
                          (sum, entry) => sum + entry.settledCount,
                          0,
                        ),
                        membership,
                        usedByOtherProjects:
                          projectId === null
                            ? null
                            : membership.some((entry) => entry.projectId !== projectId),
                      };
                    },
                  ),
                };
              }),
            )
            .pipe(Effect.catchTags({ ServerSettingsError: () => Effect.fail(unavailable()) }));
        }),
      ),
      scient_thread_sections_manage: McpToolAccess.writesEnvironment(
        Effect.fnUntraced(function* (input, check) {
          const settings = yield* ServerSettingsService.ServerSettingsService;
          const random = yield* SecureRandom.SecureRandom;
          return yield* settings
            .withThreadSectionCatalog(
              Effect.fnUntraced(function* ({ read, write: persist }) {
                const current = yield* read;
                const context = yield* check;
                const write = (patch: Parameters<typeof persist>[0]) =>
                  check.pipe(Effect.andThen(persist(patch)));
                const projectId = yield* projectScope(context, input.projectId);
                const { environmentId, requestNamespace } = context.scope;
                const catalog = readThreadSections(current.threadSections);
                const generalIndex = current.threadSectionsGeneralIndex;
                const order = sectionLayoutOrder(catalog, generalIndex);
                if (input.action === "create") {
                  if (input.name === undefined) return yield* invalid("Create requires name.");
                  const result = catalogWithCreatedSection(
                    catalog,
                    input.name,
                    ThreadSectionId.make(yield* random.uuidV4()),
                    {
                      createdInProjects: projectId === null ? [] : [{ environmentId, projectId }],
                    },
                  );
                  if (result.changed)
                    yield* saveLayout(write, current, { catalog: result.catalog, generalIndex });
                  return {
                    status: result.changed ? ("updated" as const) : ("unchanged" as const),
                    sectionId: result.section.id,
                  };
                }
                if (input.action === "reorder") {
                  const ids = input.orderedSectionIds;
                  const assigned = new Set(ids);
                  if (
                    ids === undefined ||
                    ids.length !== order.length ||
                    assigned.size !== order.length ||
                    !order.every((id) => assigned.has(ThreadSectionId.make(id)))
                  ) {
                    return yield* invalid(
                      "List sections, then pass all section IDs and __general__ exactly once in orderedSectionIds.",
                    );
                  }
                  if (order.every((id, index) => id === ids[index]))
                    return { status: "unchanged" as const };
                  yield* saveLayout(write, current, layoutFromGroupOrder(catalog, ids));
                  return { status: "updated" as const };
                }
                if (input.action === "undo_delete") {
                  if (input.undoToken === undefined)
                    return yield* invalid("Undo requires the undoToken from delete.");
                  const receipt = yield* Cache.getOption(undoReceipts, input.undoToken);
                  if (Option.isNone(receipt) || receipt.value.owner !== requestNamespace) {
                    return yield* invalid(
                      "The Undo token expired or belongs to a different session.",
                    );
                  }
                  const undo = receipt.value;
                  const { section } = undo.removed;
                  if (catalog.some(({ id }) => id === section.id)) {
                    return yield* invalid("The deleted section's ID is already in use.");
                  }
                  if (!catalogWithCreatedSection(catalog, section.name, section.id).created) {
                    return yield* invalid(
                      "A section with that name already exists. Rename it before undoing the deletion.",
                    );
                  }
                  yield* saveLayout(write, current, restoreLayout(current, undo)).pipe(
                    Effect.andThen(Cache.invalidate(undoReceipts, input.undoToken)),
                    Effect.uninterruptible,
                  );
                  return { status: "updated" as const, sectionId: section.id };
                }
                const sectionId = input.sectionId;
                if (sectionId === undefined)
                  return yield* invalid("This action requires sectionId.");
                if (sectionId === general)
                  return yield* invalid(
                    "General can be reordered. Its name and existence are fixed.",
                  );
                if (input.action === "rename") {
                  if (input.name === undefined) return yield* invalid("Rename requires name.");
                  const result = catalogWithRenamedSection(catalog, sectionId, input.name);
                  switch (result.kind) {
                    case "missing":
                      return yield* sectionMissing();
                    case "duplicate":
                      return yield* invalid(
                        `That name already belongs to section ${result.existing.id}.`,
                      );
                    case "unchanged":
                      return { status: "unchanged" as const, sectionId };
                    case "renamed":
                      yield* saveLayout(write, current, { catalog: result.catalog, generalIndex });
                      return { status: "updated" as const, sectionId };
                  }
                }
                const layout = catalogWithoutSection(catalog, generalIndex, sectionId);
                if (layout.removed === null) return yield* sectionMissing();
                const threads = yield* context.threads
                  .listActiveShellIndex()
                  .pipe(Effect.mapError(unavailable));
                const members = threads.filter((thread) => thread.sectionId === sectionId);
                const blockers = catalogMembership(
                  environmentId,
                  new Set([sectionId]),
                  members,
                )(sectionId).map((blocker) => ({
                  ...blocker,
                  ...(projectId !== null &&
                  blocker.projectId !== projectId &&
                  context.caller !== undefined
                    ? {}
                    : {
                        threadIds: members
                          .filter((thread) => thread.projectId === blocker.projectId)
                          .slice(0, 100)
                          .map(({ id }) => id),
                      }),
                }));
                if (blockers.length > 0) {
                  return {
                    status: "occupied" as const,
                    sectionId,
                    blockers,
                    next: "Refile the non-archived threads in each listed project, then retry deletion. Open that project in the sidebar or use a credential authorized to move its threads.",
                  };
                }
                const undoToken = yield* random.uuidV4();
                yield* saveLayout(write, current, layout).pipe(
                  Effect.andThen(
                    Cache.set(undoReceipts, undoToken, {
                      owner: requestNamespace,
                      removed: layout.removed,
                      orderedIds: order,
                    }),
                  ),
                  Effect.uninterruptible,
                );
                return { status: "updated" as const, sectionId, undoToken };
              }),
            )
            .pipe(Effect.catchTags({ ServerSettingsError: () => Effect.fail(unavailable()) }));
        }),
      ),
      scient_thread_sections_move: McpToolAccess.writesThreads(
        (input) => input.threadIds ?? [undefined],
        Effect.fnUntraced(function* (input) {
          const context = yield* readCaller();
          yield* assertNotLinked(context, "file threads in this environment's section catalog");
          const ids = input.threadIds ?? (context.caller === undefined ? [] : [context.caller.id]);
          if (ids.length === 0)
            return yield* invalid("Pass threadIds when calling from outside a thread.");
          const targets = yield* Effect.forEach(
            new Set(ids),
            Effect.fnUntraced(function* (threadId) {
              const shell = yield* context.threads
                .getThreadShell(threadId)
                .pipe(Effect.mapError(unavailable));
              if (
                shell === null ||
                shell.deletedAt !== null ||
                (context.caller !== undefined && shell.projectId !== context.caller.projectId)
              ) {
                return { threadId, failure: moveTargetFailure(threadId) };
              }
              if (shell.archivedAt !== null) {
                return {
                  threadId,
                  failure: invalid("Unarchive this thread before moving it to another section."),
                };
              }
              return { threadId, failure: undefined };
            }),
          );
          const sectionId = input.sectionId === general ? null : input.sectionId;
          if (sectionId !== null) {
            const settings = yield* ServerSettingsService.ServerSettingsService;
            yield* settings
              .withThreadSectionCatalog(
                Effect.fnUntraced(function* ({ read, write }) {
                  const current = yield* read;
                  const { threadSections, threadSectionsGeneralIndex } = current;
                  if (!threadSections.some(({ id }) => id === sectionId))
                    return yield* sectionMissing();
                  if (targets.every(({ failure }) => failure !== undefined)) return;
                  const catalog = catalogWithOccupiedSection(
                    threadSections,
                    sectionId,
                    context.scope.environmentId,
                  );
                  if (catalog !== null)
                    yield* saveLayout(write, current, {
                      catalog,
                      generalIndex: threadSectionsGeneralIndex,
                    });
                }),
              )
              .pipe(Effect.catchTags({ ServerSettingsError: () => Effect.fail(unavailable()) }));
          }
          const results = [];
          for (const { threadId, failure } of targets) {
            if (failure !== undefined) {
              results.push({ threadId, status: "failed" as const, failure });
              continue;
            }
            const result = yield* context.threads
              .dispatch({
                type: "thread.section.set",
                commandId: yield* newCommandId(),
                threadId,
                sectionId,
              })
              .pipe(
                Effect.provideService(SectionFilingProject, context.caller?.projectId),
                Effect.mapError((error) =>
                  error._tag === "OrchestratorThreadAboveModeLimitError"
                    ? new OrchestratorMcpFailure({
                        code:
                          error.mode === "runtime"
                            ? "runtime_mode_escalation_denied"
                            : "interaction_mode_escalation_denied",
                        message: error.message,
                      })
                    : dispatchFailure(error),
                ),
                Effect.result,
              );
            results.push(
              Result.isFailure(result)
                ? { threadId, status: "failed" as const, failure: result.failure }
                : {
                    threadId,
                    status:
                      result.success.storedEvents.length > 0
                        ? ("moved" as const)
                        : ("unchanged" as const),
                  },
            );
          }
          return { sectionId: input.sectionId, results };
        }),
        { callerProjectOnly: true },
      ),
    };
  }),
);
