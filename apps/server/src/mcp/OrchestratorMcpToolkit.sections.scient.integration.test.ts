import { CommandId, ProjectId, ThreadId, ThreadSectionId } from "@t3tools/contracts";
import { GENERAL_SECTION_GROUP_ID } from "@t3tools/shared/threadSectionCatalog";
import { expect, it } from "@effect/vitest";
import { McpServer } from "effect/ai";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { DispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { SectionFiling } from "../scient/threadSections/settingsGate.ts";
import { ThreadSectionsToolkit } from "../scient/threadSections/tools.ts";
import {
  codexSelection,
  makeWithToolkit,
  parentThreadId,
  projectId,
  type ToolkitFixture,
} from "./orchestratorMcpToolkit.scient.testkit.ts";

const withToolkit = makeWithToolkit(Effect.service(McpServer.McpServer));
const tools = ThreadSectionsToolkit.tools;
const decodeManage = Schema.decodeUnknownEffect(tools.scient_thread_sections_manage.successSchema);
const decodeList = Schema.decodeUnknownEffect(tools.scient_thread_sections_list.successSchema);
const decodeMove = Schema.decodeUnknownEffect(tools.scient_thread_sections_move.successSchema);
const general = ThreadSectionId.make(GENERAL_SECTION_GROUP_ID);
const foreignProjectId = ProjectId.make("project:other-section-project");
const foreign = ThreadId.make("thread:foreign-section");
const archived = ThreadId.make("thread:archived-section");
const deleted = ThreadId.make("thread:deleted-section");
const former = ThreadId.make("thread:former-section");
const pinned = ThreadId.make("thread:pinned-section");
const settled = ThreadId.make("thread:settled-section");
const supervised = ThreadId.make("thread:supervised-section");

const createThread = (
  fx: ToolkitFixture,
  threadId: ThreadId,
  project = projectId,
  runtimeMode: "full-access" | "approval-required" = "full-access",
) =>
  fx.orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`${threadId}:create`),
    threadId,
    projectId: project,
    title: threadId,
    modelSelection: codexSelection,
    runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });

const createSection = Effect.fn("test.createSection")(function* (fx: ToolkitFixture, name: string) {
  const call = yield* fx.invoke(tools.scient_thread_sections_manage.name, {
    action: "create",
    name,
  });
  expect(call.isError).toBe(false);
  const created = yield* decodeManage(call.structuredContent);
  expect(created.status).toBe("updated");
  return created.sectionId!;
});

it.live("lists actual non-archived membership and refuses occupied deletion", () =>
  withToolkit((fx) =>
    Effect.gen(function* () {
      yield* fx.startParent;
      const scope = yield* fx.callerScopeFor(parentThreadId);
      const section = yield* createSection(fx, "  some   research  ");
      const threads = yield* ThreadManagement.ThreadManagementService;
      const file = (threadId: ThreadId, sectionId = section) =>
        threads.dispatch({
          type: "thread.section.set",
          commandId: CommandId.make(`${threadId}:file`),
          threadId,
          sectionId,
        });
      yield* file(parentThreadId);
      yield* createThread(fx, foreign, foreignProjectId);
      yield* file(foreign);
      yield* fx.orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("section:foreign:settle"),
        threadId: foreign,
      });
      for (const [threadId, type] of [
        [archived, "thread.archive"],
        [deleted, "thread.delete"],
      ] as const) {
        yield* createThread(fx, threadId);
        yield* file(threadId);
        yield* fx.orchestrator.dispatch({
          type,
          commandId: CommandId.make(`${threadId}:remove`),
          threadId,
        });
      }
      yield* createThread(fx, former);
      // Deleting a section in the sidebar keeps its members' IDs.
      yield* file(former, yield* createSection(fx, "Removed"));
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.updateSettings({
        threadSections: (yield* settings.getSettings).threadSections.filter(
          ({ id }) => id === section,
        ),
      });
      const readOnly = {
        ...scope,
        thread: undefined,
        client: { sessionId: "outside-reader", label: "Reader", access: "read-only" as const },
      };
      const outside = yield* fx.invokeAs(readOnly, tools.scient_thread_sections_list.name, {});
      expect((yield* decodeList(outside.structuredContent)).projectId).toBeNull();
      const listed = yield* fx.invoke(tools.scient_thread_sections_list.name, {});
      expect(listed.isError).toBe(false);
      const { sections } = yield* decodeList(listed.structuredContent);
      const own = {
        environmentId: scope.environmentId,
        projectId,
        activeCount: 1,
        settledCount: 0,
      };
      const other = {
        environmentId: scope.environmentId,
        projectId: foreignProjectId,
        activeCount: 0,
        settledCount: 1,
      };
      expect(sections.map(({ sectionId }) => sectionId)).toEqual([general, section]);
      expect(sections[0]).toMatchObject({
        sectionId: general,
        activeCount: 1,
        settledCount: 0,
        usedByOtherProjects: false,
      });
      expect(sections[1]).toMatchObject({
        sectionId: section,
        name: "Some research",
        activeCount: 1,
        settledCount: 1,
        createdInProjects: [{ environmentId: scope.environmentId, projectId }],
        membership: [own, other],
        usedByOtherProjects: true,
      });
      const denied = yield* fx.invokeAs(readOnly, tools.scient_thread_sections_manage.name, {
        action: "delete",
        sectionId: section,
      });
      expect(denied.isError).toBe(true);
      const refused = yield* fx.invoke(tools.scient_thread_sections_manage.name, {
        action: "delete",
        sectionId: section,
      });
      // Exact, so another project's thread IDs cannot appear.
      const blocked = yield* decodeManage(refused.structuredContent);
      expect(blocked.status === "occupied" && blocked.blockers).toEqual([
        { ...own, threadIds: [parentThreadId] },
        other,
      ]);
    }),
  ),
);

it.live(
  "files a batch through the native projection and publishes metadata without changing lifecycle",
  () =>
    withToolkit((fx) =>
      Effect.gen(function* () {
        yield* fx.startParent;
        const sectionId = yield* createSection(fx, "Follow-up");
        for (const threadId of [pinned, settled, archived]) yield* createThread(fx, threadId);
        yield* createThread(fx, foreign, foreignProjectId);
        yield* createThread(fx, supervised, projectId, "approval-required");
        yield* fx.orchestrator.dispatch({
          type: "thread.pin",
          commandId: CommandId.make("section:pin"),
          threadId: pinned,
          orderKey: "g",
        });
        yield* fx.orchestrator.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make("section:snooze"),
          threadId: pinned,
          snoozedUntil: "2099-01-01T00:00:00.000Z",
        });
        yield* fx.orchestrator.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("section:settle"),
          threadId: settled,
        });
        yield* fx.orchestrator.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("section:archive"),
          threadId: archived,
        });
        const before = yield* Effect.forEach([pinned, settled], (threadId) =>
          fx.projection(threadId),
        );
        const event = yield* fx.orchestrator
          .streamStoredEventsFrom({
            threadId: pinned,
            eventType: "thread.metadata-updated",
            afterSequence: yield* fx.orchestrator.getThreadEventSequence(pinned),
          })
          .pipe(Stream.runHead, Effect.forkScoped);
        const call = yield* fx.invoke(tools.scient_thread_sections_move.name, {
          sectionId,
          threadIds: [pinned, archived, foreign, settled, pinned],
        });
        expect(call.isError).toBe(false);
        expect(yield* decodeMove(call.structuredContent)).toMatchObject({
          sectionId,
          results: [
            { threadId: pinned, status: "moved" },
            { threadId: archived, status: "failed", failure: { code: "invalid_request" } },
            { threadId: foreign, status: "failed", failure: { code: "thread_not_found" } },
            { threadId: settled, status: "moved" },
          ],
        });
        for (const original of before) {
          expect((yield* fx.projection(original.thread.id)).thread).toEqual({
            ...original.thread,
            sectionId,
          });
          expect((yield* fx.orchestrator.getThreadShell(original.thread.id))?.sectionId).toBe(
            sectionId,
          );
        }
        expect(Option.getOrThrow(yield* Fiber.join(event)).event).toMatchObject({
          type: "thread.metadata-updated",
          payload: { sectionId, updatedAt: before[0]!.thread.updatedAt },
        });
        expect((yield* fx.orchestrator.getThreadShell(foreign))?.sectionId ?? null).toBeNull();
        // Only a filing that commits restarts an empty section's cleanup date.
        const empty = yield* createSection(fx, "Empty");
        const emptySince = "2026-11-01T00:00:00.000Z";
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({
          threadSections: (yield* settings.getSettings).threadSections.map((section) =>
            section.id === empty ? { ...section, emptySince } : section,
          ),
        });
        const readEmpty = settings.getSettings.pipe(
          Effect.map(({ threadSections }) => threadSections.find(({ id }) => id === empty)),
        );
        const scope = yield* fx.callerScopeFor(parentThreadId);
        const moveLimited = (threadIds: ReadonlyArray<ThreadId>) =>
          fx
            .invokeAs(
              {
                ...scope,
                thread: undefined,
                client: { sessionId: "limited", label: "Limited", access: "approval-required" },
              },
              tools.scient_thread_sections_move.name,
              { sectionId: empty, threadIds },
            )
            .pipe(Effect.flatMap((call) => decodeMove(call.structuredContent)));
        const aboveLimit = {
          threadId: pinned,
          status: "failed",
          failure: { code: "runtime_mode_escalation_denied" },
        };
        expect((yield* moveLimited([pinned])).results).toMatchObject([aboveLimit]);
        expect((yield* readEmpty)?.emptySince).toBe(emptySince);
        // A thread above the caller's mode limit fails alone; the one after it still moves.
        expect((yield* moveLimited([pinned, supervised])).results).toMatchObject([
          aboveLimit,
          { threadId: supervised, status: "moved" },
        ]);
        const filed = yield* readEmpty;
        expect(filed).not.toHaveProperty("emptySince");
        expect(filed?.environmentIds).toEqual([scope.environmentId]);
        // A thread that left the project after preflight is refused before its modes are compared.
        const threads = yield* ThreadManagement.ThreadManagementService;
        const left = yield* threads
          .dispatch({
            type: "thread.section.set",
            commandId: CommandId.make("section:left-project"),
            threadId: foreign,
            sectionId: empty,
          })
          .pipe(
            Effect.provideService(SectionFiling, {
              environmentId: scope.environmentId,
              projectId,
            }),
            Effect.provideService(DispatchModeLimit, {
              runtimeMode: "approval-required",
              interactionMode: "plan",
            }),
            Effect.flip,
          );
        expect(left).toMatchObject({
          _tag: "OrchestratorDispatchError",
          cause: "The thread is no longer in the calling project.",
        });
        const missingTarget = yield* fx.invoke(tools.scient_thread_sections_move.name, {
          sectionId: "missing-section",
          threadIds: [pinned, settled],
        });
        expect(missingTarget.isError).toBe(true);
        expect((yield* fx.orchestrator.getThreadShell(pinned))?.sectionId).toBe(sectionId);
        const repeated = yield* fx.invoke(tools.scient_thread_sections_move.name, {
          sectionId,
          threadIds: [pinned],
        });
        expect(yield* decodeMove(repeated.structuredContent)).toMatchObject({
          results: [{ threadId: pinned, status: "unchanged" }],
        });
        const cleared = yield* fx.invoke(tools.scient_thread_sections_move.name, {
          sectionId: general,
          threadIds: [settled],
        });
        expect(yield* decodeMove(cleared.structuredContent)).toMatchObject({
          results: [{ threadId: settled, status: "moved" }],
        });
        expect((yield* fx.projection(settled)).thread).toEqual({
          ...before[1]!.thread,
          sectionId: null,
        });
      }).pipe(Effect.scoped),
    ),
);

it.live(
  "serializes filing against deletion and undoes it from another session within 30 days",
  () =>
    withToolkit((fx) =>
      Effect.gen(function* () {
        yield* fx.startParent;
        const manage = tools.scient_thread_sections_manage.name;
        const sectionId = yield* createSection(fx, "Research");
        const other = yield* createSection(fx, "Writing");
        const named = yield* fx.invoke(manage, {
          action: "rename",
          sectionId,
          name: "Experiments",
        });
        expect(yield* decodeManage(named.structuredContent)).toEqual({
          status: "updated",
          sectionId,
        });
        const ordered = yield* fx.invoke(manage, {
          action: "reorder",
          orderedSectionIds: [sectionId, general, other],
        });
        expect(ordered.isError).toBe(false);
        const rejectGeneral = yield* fx.invoke(manage, { action: "delete", sectionId: general });
        expect(rejectGeneral.isError).toBe(true);
        const threads = yield* ThreadManagement.ThreadManagementService;
        const [deletion, filing] = yield* Effect.all(
          [
            fx
              .invoke(manage, { action: "delete", sectionId })
              .pipe(Effect.flatMap((call) => decodeManage(call.structuredContent))),
            threads
              .dispatch({
                type: "thread.section.set",
                threadId: parentThreadId,
                commandId: CommandId.make("section:racing-file"),
                sectionId,
              })
              .pipe(Effect.option),
          ],
          { concurrency: "unbounded" },
        );
        expect(Option.isSome(filing)).toBe(deletion.status === "occupied");
        if (deletion.status === "occupied") {
          const cleared = yield* fx.invoke(tools.scient_thread_sections_move.name, {
            sectionId: general,
          });
          expect(cleared.isError).toBe(false);
        }
        const removed =
          deletion.status === "occupied"
            ? yield* fx
                .invoke(manage, { action: "delete", sectionId })
                .pipe(Effect.flatMap((call) => decodeManage(call.structuredContent)))
            : deletion;
        expect(removed.status).toBe("updated");
        const settings = yield* ServerSettings.ServerSettingsService;
        const expiredId = ThreadSectionId.make("expired-section");
        const now = yield* DateTime.now;
        const expired = {
          section: { id: expiredId, name: "Expired", order: 0 },
          previousId: null,
          nextId: general,
          deletedAt: DateTime.formatIso(DateTime.subtract(now, { days: 31 })),
        };
        yield* settings.withThreadSectionCatalog(({ read, write }) =>
          read.pipe(
            Effect.flatMap(({ threadSections, threadSectionsDeleted }) =>
              write({ threadSections }, [...threadSectionsDeleted, expired]),
            ),
          ),
        );
        // A fresh CLI credential: no thread and a new session.
        const freshCli = {
          ...(yield* fx.callerScopeFor(parentThreadId)),
          requestNamespace: "client:fresh-cli",
          thread: undefined,
          client: { sessionId: "fresh-cli", label: "CLI", access: "full-access" as const },
        };
        const list = fx
          .invokeAs(freshCli, tools.scient_thread_sections_list.name, {})
          .pipe(Effect.flatMap((call) => decodeList(call.structuredContent)));
        expect((yield* list).deleted).toMatchObject([{ sectionId, name: "Experiments" }]);
        const undo = (id: ThreadSectionId) =>
          fx.invokeAs(freshCli, manage, { action: "undo_delete", sectionId: id });
        expect((yield* undo(expiredId)).isError).toBe(true);
        const reordered = yield* fx.invoke(manage, {
          action: "reorder",
          orderedSectionIds: [other, general],
        });
        expect(reordered.isError).toBe(false);
        expect(yield* decodeManage((yield* undo(sectionId)).structuredContent)).toEqual({
          status: "updated",
          sectionId,
        });
        const restored = yield* list;
        expect(restored.sections).toMatchObject([
          { sectionId: other },
          { sectionId, name: "Experiments" },
          { sectionId: general },
        ]);
        expect(restored.deleted).toEqual([]);
        expect(yield* decodeManage((yield* undo(sectionId)).structuredContent)).toEqual({
          status: "unchanged",
          sectionId,
        });
      }),
    ),
);
