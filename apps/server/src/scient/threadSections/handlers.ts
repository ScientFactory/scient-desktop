import {
  type DeletedThreadSection,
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
  catalogWithoutSection,
  layoutFromGroupOrder,
  readThreadSections,
  sectionLayoutOrder,
  type SectionLayout,
} from "@t3tools/shared/threadSectionCatalog";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { assertNotLinked } from "../../mcp/linkOrigin.ts";
import {
  assertTargetWithinLimits,
  dispatchFailure,
  newCommandId,
  readCaller,
  type Caller,
  unavailable,
} from "../../mcp/threadAccess.ts";
import { DispatchModeLimit } from "../../orchestration-v2/DispatchModeLimit.ts";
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
    deleted?: ReadonlyArray<DeletedThreadSection>,
  ) => Effect.Effect<ServerSettings, E, R>,
  current: ThreadSectionsPrecondition,
  layout: SectionLayout,
  // Saved in the same write, so a deletion and its Undo never part.
  deleted?: ReadonlyArray<DeletedThreadSection>,
) {
  const saved = yield* write(
    {
      threadSections: layout.catalog,
      threadSectionsGeneralIndex: layout.generalIndex,
      threadSectionsExpected: current,
    },
    deleted,
  );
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

const UNDO_FOR_MS = 30 * 24 * 60 * 60 * 1000;

/** Deletions still within Undo, without sections that are back in the catalog. */
const restorable = Effect.fn("ThreadSections.restorable")(function* (
  current: Pick<ServerSettings, "threadSections" | "threadSectionsDeleted">,
) {
  const oldest = (yield* Clock.currentTimeMillis) - UNDO_FOR_MS;
  const live = new Set(current.threadSections.map(({ id }) => id));
  return current.threadSectionsDeleted.filter(
    ({ section, deletedAt }) => !live.has(section.id) && Date.parse(deletedAt) > oldest,
  );
});

/** Restore beside a surviving neighbor, or last, without undoing any later reorder. */
function restoreLayout(
  current: ThreadSectionsPrecondition,
  { section, previousId, nextId }: DeletedThreadSection,
): SectionLayout {
  const catalog = readThreadSections(current.threadSections);
  const order = sectionLayoutOrder(catalog, current.threadSectionsGeneralIndex);
  const index =
    nextId !== null && order.includes(nextId)
      ? order.indexOf(nextId)
      : previousId !== null && order.includes(previousId)
        ? order.indexOf(previousId) + 1
        : order.length;
  // A restored section starts a fresh empty-section clock.
  const { emptySince: _emptySince, ...restored } = section;
  return layoutFromGroupOrder([...catalog, restored], order.toSpliced(index, 0, section.id));
}

const moveTargetFailure = (threadId: ThreadId) =>
  new OrchestratorMcpFailure({
    code: "thread_not_found",
    message: `Thread ${threadId} was not found in the allowed project and environment.`,
  });

export const layer = McpToolAccess.toLayer(ThreadSectionsToolkit, {
  scient_thread_sections_list: McpToolAccess.reads(
    Effect.fnUntraced(function* () {
      const context = yield* readCaller();
      yield* assertNotLinked(context, "list this environment's section catalog and project usage");
      const projectId = context.caller?.projectId ?? null;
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
                    settledCount: membership.reduce((sum, entry) => sum + entry.settledCount, 0),
                    membership,
                    usedByOtherProjects:
                      projectId === null
                        ? null
                        : membership.some((entry) => entry.projectId !== projectId),
                  };
                },
              ),
              deleted: (yield* restorable(current)).map(({ section, deletedAt }) => ({
                sectionId: section.id,
                name: section.name,
                deletedAt,
              })),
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
            const write = (...edit: Parameters<typeof persist>) =>
              check.pipe(Effect.andThen(persist(...edit)));
            const projectId = yield* projectScope(context, input.projectId);
            const { environmentId } = context.scope;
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
            const sectionId = input.sectionId;
            if (sectionId === undefined) return yield* invalid("This action requires sectionId.");
            if (sectionId === general)
              return yield* invalid("General can be reordered. Its name and existence are fixed.");
            // Any full-access caller may undo: each could already recreate the section.
            if (input.action === "undo_delete") {
              if (catalog.some(({ id }) => id === sectionId))
                return { status: "unchanged" as const, sectionId };
              const deleted = yield* restorable(current);
              const entry = deleted.find(({ section }) => section.id === sectionId);
              if (entry === undefined) {
                return yield* invalid(
                  "That deletion can't be undone. List sections to see which can.",
                );
              }
              if (!catalogWithCreatedSection(catalog, entry.section.name, sectionId).created) {
                return yield* invalid(
                  "A section with that name already exists. Rename it before undoing the deletion.",
                );
              }
              yield* saveLayout(
                write,
                current,
                restoreLayout(current, entry),
                deleted.filter((other) => other !== entry),
              );
              return { status: "updated" as const, sectionId };
            }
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
            yield* saveLayout(write, current, layout, [
              ...(yield* restorable(current)),
              {
                section: layout.removed.section,
                previousId: order[order.indexOf(sectionId) - 1] ?? null,
                nextId: order[order.indexOf(sectionId) + 1] ?? null,
                deletedAt: DateTime.formatIso(yield* DateTime.now),
              },
            ]);
            return { status: "updated" as const, sectionId };
          }),
        )
        .pipe(Effect.catchTags({ ServerSettingsError: () => Effect.fail(unavailable()) }));
    }),
  ),
  scient_thread_sections_move: McpToolAccess.writesThreads(
    // Each target is checked below and under its lock, so one refusal leaves the rest of the batch.
    () => [],
    Effect.fnUntraced(function* (input) {
      const context = yield* readCaller();
      yield* assertNotLinked(context, "file threads in this environment's section catalog");
      const ids = input.threadIds ?? (context.caller === undefined ? [] : [context.caller.id]);
      if (ids.length === 0)
        return yield* invalid("Pass threadIds when calling from outside a thread.");
      const limits = (yield* DispatchModeLimit) ?? context.limits;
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
          // Checked before the section is marked occupied, and again under the thread's lock.
          const limited = yield* assertTargetWithinLimits(limits, shell).pipe(Effect.result);
          return { threadId, failure: Result.isFailure(limited) ? limited.failure : undefined };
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
                    // The thread may have left this project, so its modes stay private.
                    message: "This thread's mode is above this caller's limit.",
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
  ),
});
