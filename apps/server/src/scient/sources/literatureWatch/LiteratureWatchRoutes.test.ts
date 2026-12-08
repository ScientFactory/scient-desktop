// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Temporary Library fixtures for watch route tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import {
  ensureScientLibrary,
  scientLibraryLocation,
} from "@scientfactory/scient-sources/library-root";
import { readLiteratureWatchBriefing } from "@scientfactory/scient-sources/literature-watch-store";
import {
  ProjectId,
  ProviderInstanceId,
  type ScheduledTask,
  type ScheduledTaskId,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { ScheduledTaskService } from "../../../scheduledTasks/ScheduledTaskService.ts";
import {
  literatureWatchAbstracts,
  literatureWatchTitles,
  publishLiteratureWatch,
  startLiteratureWatchRun,
} from "./LiteratureWatchOperations.ts";
import {
  changeLibraryLiteratureWatch,
  createLibraryLiteratureWatch,
  listLibraryLiteratureWatches,
  readLibraryLiteratureWatch,
  updateLibraryLiteratureWatch,
} from "./LiteratureWatchRoutes.ts";

vi.mock("../metadataHttp.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../metadataHttp.ts")>();
  const notFound = async (): Promise<never> => {
    throw new Error("HTTP 404");
  };
  return {
    ...actual,
    requestMetadata: async (url: URL) => ({ status: 404, body: "", url }),
    requestMetadataText: notFound,
    requestMetadataJson: notFound,
  };
});

const runner = {
  projectId: ProjectId.make("project-watch-test"),
  modelSelection: {
    provider: "codex" as const,
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  },
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
};

function makeFakeScheduleLayer() {
  const tasks = new Map<string, ScheduledTask>();
  const runNowIds: string[] = [];
  const deletedIds: string[] = [];

  const scheduler = Layer.mock(ScheduledTaskService)({
    list: () => Effect.succeed({ tasks: [...tasks.values()] }),
    upsert: (input: ScheduledTaskUpsertInput) => {
      const id = (input.id ?? `task-${tasks.size + 1}`) as ScheduledTaskId;
      const task = {
        id,
        title: input.title,
        prompt: input.prompt,
        enabled: input.enabled ?? true,
        schedule: input.schedule,
        projectId: input.projectId,
        threadId: null,
        threadMode: input.threadMode ?? "fresh_session",
        workspaceStrategy: input.workspaceStrategy ?? { type: "root" },
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        createdBy: input.createdBy ?? "agent",
        creationSource: input.creationSource ?? "mcp",
        createdAt: "2026-12-02T12:00:00.000Z",
        updatedAt: "2026-12-02T12:00:00.000Z",
        nextRunAt: "2026-12-09T12:00:00.000Z",
        lastRunAt: null,
        lastRunStatus: null,
        lastRunError: null,
        lastRunThreadId: null,
      } as unknown as ScheduledTask;
      tasks.set(id, task);
      return Effect.succeed({ task });
    },
    delete: ({ id }) => {
      deletedIds.push(id);
      tasks.delete(id);
      return Effect.succeed({ id });
    },
    runNow: ({ id }) => {
      runNowIds.push(id);
      return Effect.succeed({ task: tasks.get(id)! } as never);
    },
  });

  const projections = Layer.mock(ProjectionStoreV2)({
    getThreadShell: () => Effect.succeed(null),
  });

  return {
    layer: Layer.mergeAll(scheduler, projections),
    tasks,
    runNowIds,
    deletedIds,
  };
}

describe("LiteratureWatchRoutes", () => {
  it.effect(
    "supports create, optimistic-concurrency update, briefing triage (keep-many/note/opened), pause, and delete",
    () =>
      Effect.gen(function* () {
        const dir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-watch-routes-")),
        );
        const { layer, tasks, runNowIds, deletedIds } = makeFakeScheduleLayer();
        return yield* Effect.gen(function* () {
          yield* Effect.promise(() => ensureScientLibrary(dir));
          const library = scientLibraryLocation(dir);

          const created = yield* createLibraryLiteratureWatch({
            library,
            root: dir,
            definition: {
              title: "Hippocampal replay",
              request: "Replay and ripples in memory consolidation",
              details: "Species and sample size",
              queries: { pubmed: "hippocampal replay[tiab]" },
              everyDays: 7,
            },
            actor: "user",
            runNow: true,
            runner,
          });
          expect(created.firstRunStarted).toBe(true);
          expect(tasks.size).toBe(1);
          expect(runNowIds).toHaveLength(1);

          const initialRead = yield* readLibraryLiteratureWatch(library, created.watchId);
          expect(initialRead.watch.title).toBe("Hippocampal replay");
          const version1 = initialRead.watch.settingsVersion;

          const conflict = yield* updateLibraryLiteratureWatch(
            library,
            created.watchId,
            "stale-version",
            { title: "Should not apply" },
          );
          expect(conflict).toEqual({ settingsConflict: true });

          const updated = yield* updateLibraryLiteratureWatch(library, created.watchId, version1, {
            everyDays: 14,
          });
          expect(updated.settingsVersion).toBeDefined();
          expect(updated.settingsVersion).not.toBe(version1);

          const now = DateTime.toDateUtc(DateTime.makeUnsafe("2026-12-02T12:00:00Z"));
          const request = async (url: URL) => {
            if (url.pathname.includes("esearch")) {
              return {
                url,
                status: 200,
                body: JSON.stringify({ esearchresult: { count: "2", idlist: ["101", "102"] } }),
              };
            }
            return {
              url,
              status: 200,
              body: `<PubmedArticleSet>
                <PubmedArticle>
                  <MedlineCitation><PMID>101</PMID><Article>
                    <Journal><JournalIssue><PubDate><Year>2026</Year><Month>11</Month><Day>25</Day></PubDate></JournalIssue><Title>Nature</Title></Journal>
                    <ArticleTitle>Replay paper one</ArticleTitle>
                    <Abstract><AbstractText>First abstract.</AbstractText></Abstract>
                  </Article></MedlineCitation>
                  <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1038/test.101</ArticleId></ArticleIdList></PubmedData>
                </PubmedArticle>
                <PubmedArticle>
                  <MedlineCitation><PMID>102</PMID><Article>
                    <Journal><JournalIssue><PubDate><Year>2026</Year><Month>11</Month><Day>24</Day></PubDate></JournalIssue><Title>Neuron</Title></Journal>
                    <ArticleTitle>Replay paper two</ArticleTitle>
                    <Abstract><AbstractText>Second abstract.</AbstractText></Abstract>
                  </Article></MedlineCitation>
                  <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1016/test.102</ArticleId></ArticleIdList></PubmedData>
                </PubmedArticle>
              </PubmedArticleSet>`,
            };
          };

          const { briefing } = yield* Effect.promise(async () => {
            const run = await startLiteratureWatchRun(library, created.watchId, {
              request,
              keys: {},
              pace: (fn) => fn(),
              now,
            });
            await literatureWatchTitles(library, run, 0);
            const resumed = await startLiteratureWatchRun(library, created.watchId, {
              request,
              keys: {},
              pace: (fn) => fn(),
              now,
            });
            await literatureWatchAbstracts(library, resumed, ["c1", "c2"]);
            return publishLiteratureWatch(library, {
              watchId: created.watchId,
              runId: run.runId,
              picks: [
                { candidateId: "c1", why: "Strong match 1", details: [], evidence: "abstract" },
                { candidateId: "c2", why: "Strong match 2", details: [], evidence: "abstract" },
              ],
              summary: "Both papers advance replay [c1, c2].",
              now,
            });
          });

          const beforeOpen = yield* listLibraryLiteratureWatches(library);
          expect(beforeOpen.unread).toBe(1);

          yield* changeLibraryLiteratureWatch(
            library,
            created.watchId,
            { action: "opened", briefingId: briefing.briefingId },
            async () => [],
          );
          const afterOpen = yield* listLibraryLiteratureWatches(library);
          expect(afterOpen.unread).toBe(0);

          yield* changeLibraryLiteratureWatch(
            library,
            created.watchId,
            {
              action: "note",
              briefingId: briefing.briefingId,
              candidateId: "c1",
              note: "Great control group",
            },
            async () => [],
            "user",
          );
          const keepMany = yield* changeLibraryLiteratureWatch(
            library,
            created.watchId,
            { action: "keep-many", briefingId: briefing.briefingId, candidateIds: ["c1", "c2"] },
            async (entries) =>
              entries.map((entry, idx) => ({
                status: "found" as const,
                identifier: entry,
                retrievedAt: "2026-12-02T12:00:00.000Z",
                metadata: {
                  type: "article" as const,
                  title: idx === 0 ? "Replay paper one" : "Replay paper two",
                  creators: [],
                  issuedRaw: "2026-11-25",
                  issuedYear: 2026,
                  identifiers: [{ scheme: "doi" as const, value: entry.value }],
                  abstract: null,
                  abstractSections: [],
                  containerTitle: "Nature",
                  publisher: null,
                  volume: null,
                  issue: null,
                  pages: null,
                  language: null,
                  url: null,
                },
              })),
            "user",
          );
          expect(keepMany.keptMany).toHaveLength(2);
          expect(keepMany.keptMany?.every((entry) => entry.outcome === "imported")).toBe(true);

          const savedBriefing = yield* Effect.promise(() =>
            readLiteratureWatchBriefing(library, created.watchId, briefing.briefingId),
          );
          expect(savedBriefing.items[0]?.note).toBe("Great control group");
          expect(savedBriefing.items[0]?.noteBy).toBe("user");
          expect(savedBriefing.items[0]?.triage?.action).toBe("kept");
          expect(savedBriefing.items[1]?.triage?.action).toBe("kept");

          yield* changeLibraryLiteratureWatch(
            library,
            created.watchId,
            { action: "pause" },
            async () => [],
          );
          const pausedRead = yield* readLibraryLiteratureWatch(library, created.watchId);
          expect(pausedRead.watch.paused).toBe(true);

          yield* changeLibraryLiteratureWatch(
            library,
            created.watchId,
            { action: "delete" },
            async () => [],
          );
          expect(deletedIds).toHaveLength(1);
          const afterDelete = yield* listLibraryLiteratureWatches(library);
          expect(afterDelete.watches).toHaveLength(0);
        }).pipe(
          Effect.provide(layer),
          Effect.ensuring(Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }))),
        );
      }),
  );
});
