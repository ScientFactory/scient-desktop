import { CommandId, ProjectId, ThreadId, ThreadSectionId } from "@t3tools/contracts";
import { GENERAL_SECTION_GROUP_ID } from "@t3tools/shared/threadSectionCatalog";
import { expect, it } from "@effect/vitest";
import { McpServer } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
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

const createThread = (fx: ToolkitFixture, threadId: ThreadId, project = projectId) =>
  fx.orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`${threadId}:create`),
    threadId,
    projectId: project,
    title: threadId,
    modelSelection: codexSelection,
    runtimeMode: "full-access",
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

it.live(
  "lists actual non-archived membership, fences project moves, and refuses occupied deletion",
  () =>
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
        // Legacy or retained membership points at a section that no longer exists.
        yield* fx.orchestrator.dispatch({
          type: "thread.section.set",
          commandId: CommandId.make(`${former}:file`),
          threadId: former,
          sectionId: ThreadSectionId.make("removed-section"),
        });
        const readOnly = {
          ...scope,
          thread: undefined,
          client: { sessionId: "outside-reader", label: "Reader", access: "read-only" as const },
        };
        const listed = yield* fx.invokeAs(readOnly, tools.scient_thread_sections_list.name, {
          projectId,
        });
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
        const foreignMove = yield* fx.invoke(tools.scient_thread_sections_move.name, {
          sectionId: general,
          threadIds: [foreign],
        });
        expect(foreignMove.isError).toBe(true);
        expect((yield* fx.orchestrator.getThreadShell(foreign))?.sectionId).toBe(section);
        const refused = yield* fx.invoke(tools.scient_thread_sections_manage.name, {
          action: "delete",
          sectionId: section,
        });
        expect(yield* decodeManage(refused.structuredContent)).toMatchObject({
          status: "occupied",
          blockers: [{ ...own, threadIds: [parentThreadId] }, other],
        });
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
          threadIds: [pinned, archived, settled, pinned],
        });
        expect(call.isError).toBe(false);
        expect(yield* decodeMove(call.structuredContent)).toMatchObject({
          sectionId,
          results: [
            { threadId: pinned, status: "moved" },
            { threadId: archived, status: "failed" },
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
  "serializes filing against deletion and restores the section by a session-scoped receipt",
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
        if (removed.status === "occupied" || removed.undoToken === undefined)
          return yield* Effect.die("Missing Undo receipt");
        const { undoToken } = removed;
        const otherSession = {
          ...(yield* fx.callerScopeFor(parentThreadId)),
          requestNamespace: "unrelated-provider-session",
        };
        const stolen = yield* fx.invokeAs(otherSession, manage, {
          action: "undo_delete",
          undoToken,
        });
        expect(stolen.isError).toBe(true);
        const reordered = yield* fx.invoke(manage, {
          action: "reorder",
          orderedSectionIds: [other, general],
        });
        expect(reordered.isError).toBe(false);
        const undone = yield* fx.invoke(manage, { action: "undo_delete", undoToken });
        expect(yield* decodeManage(undone.structuredContent)).toEqual({
          status: "updated",
          sectionId,
        });
        const listed = yield* fx.invoke(tools.scient_thread_sections_list.name, {});
        expect((yield* decodeList(listed.structuredContent)).sections).toMatchObject([
          { sectionId: other },
          { sectionId, name: "Experiments" },
          { sectionId: general },
        ]);
        const repeated = yield* fx.invoke(manage, { action: "undo_delete", undoToken });
        expect(repeated.isError).toBe(true);
      }),
    ),
);
