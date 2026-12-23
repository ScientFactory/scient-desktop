// oxlint-disable effecttsgo/node-builtin-import -- Synthetic project filesystem fixtures only.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { initializeScientProject } from "@scientfactory/project-init";
import { listScientSourceRecords } from "@scientfactory/scient-sources/store";
import { afterEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  advanceSourceImport,
  beginLocalPdfImport,
  beginZoteroImport,
  retrySourceImport,
  uploadLocalPdfSource,
} from "../scient/sources/ScientSourcesCoordinator.ts";
import {
  observeSourceImport,
  type SourceImportObserver,
} from "../scient/sources/SourceImportObservation.ts";
import {
  fakeZoteroAccess,
  fakeZoteroTransport,
  zoteroItem,
} from "../scient/sources/Zotero.testkit.ts";
import { discardLocalPdfImportMaterial } from "../scient/sources/LocalPdfSourceAdapter.ts";
import { AnalyticsService } from "./AnalyticsService.ts";
import { ScientAnalyticsAvailability } from "./ScientAnalytics.ts";
import { makeSourceImportAnalytics } from "./SourceImportAnalytics.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";

vi.mock("../scient/sources/LocalPdfSourceAdapter.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../scient/sources/LocalPdfSourceAdapter.ts")>();
  return {
    ...original,
    discardLocalPdfImportMaterial: vi.fn(original.discardLocalPdfImportMaterial),
  };
});

const roots: string[] = [];
const encodeJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const privateMarker = "PRIVATE_RESEARCH_CONTENT";

async function project() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-import-analytics-"));
  roots.push(root);
  await initializeScientProject({ root });
  return root;
}

function analyticsFixture() {
  const events: { name: string; properties: Readonly<Record<string, unknown>> | undefined }[] = [];
  const availability = { available: true };
  const service = AnalyticsService.of({
    ...makeTestAnalytics(),
    record: (name, properties) =>
      Effect.sync(() => {
        events.push({ name, properties });
        return true;
      }),
    flush: Effect.void,
  });
  const observer = () =>
    makeSourceImportAnalytics("user").pipe(
      Effect.provideService(AnalyticsService, service),
      Effect.provideService(ScientAnalyticsAvailability, availability),
    );
  return { events, observer };
}

afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(
    roots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

describe("source import outcome analytics", () => {
  it.effect(
    "keeps a saved source completion when later batch cleanup fails and retry skips it",
    () =>
      Effect.gen(function* () {
        const f = analyticsFixture();
        const observer = yield* f.observer();
        yield* Effect.promise(async () => {
          const root = await project();
          const keys = [];
          for (const name of ["first", "second"]) {
            const path = NodePath.join(root, `${name}.pdf`);
            await NodeFSP.writeFile(path, `%PDF-1.7\n${name}\n`, "utf8");
            const { item } = await uploadLocalPdfSource({
              root,
              sourcePath: path,
              fileName: `${name}.pdf`,
            });
            keys.push(item.candidate.sourceKey);
          }
          const operationId = "cleanup";
          await beginLocalPdfImport({
            root,
            operationId,
            itemKeys: keys,
            possibleMetadataMatchOverrides: [],
          });
          vi.mocked(discardLocalPdfImportMaterial).mockRejectedValueOnce(
            new Error("PRIVATE cleanup failure"),
          );
          const failed = await advanceSourceImport({ root, operationId }, observer);
          expect(failed.items.map((item) => item.state)).toEqual(["failed", "pending"]);
          expect(await listScientSourceRecords(root)).toHaveLength(1);
          await retrySourceImport({ root, operationId, itemKeys: [keys[0]!] });
          const retried = await advanceSourceImport({ root, operationId }, observer);
          expect(retried.items.map((item) => item.state)).toEqual(["skipped", "pending"]);
          await advanceSourceImport({ root, operationId }, observer);
          expect(await listScientSourceRecords(root)).toHaveLength(2);
          expect(f.events.map((event) => event.name)).toEqual([
            "scient.operation.started",
            "scient.operation.completed",
            "scient.operation.started",
            "scient.operation.skipped",
            "scient.operation.started",
            "scient.operation.completed",
          ]);
          expect(encodeJson(f.events)).not.toContain("PRIVATE");
        });
      }),
  );

  it.effect(
    "observes mixed Zotero batch results without exporting source metadata or error text",
    () =>
      Effect.gen(function* () {
        const f = analyticsFixture();
        const observer = yield* f.observer();
        yield* Effect.promise(async () => {
          const root = await project();
          const zotero = fakeZoteroAccess(
            fakeZoteroTransport({
              items: new Map([
                [
                  "ABCD2345",
                  {
                    item: zoteroItem("ABCD2345", {
                      title: privateMarker,
                      abstractNote: privateMarker,
                      DOI: "10.1000/private-research",
                    }),
                    children: [],
                  },
                ],
              ]),
              failures: new Map([["ABCD2346", new Error(`secret /private/path ${privateMarker}`)]]),
            }),
          );
          await beginZoteroImport({
            root,
            operationId: "zotero",
            itemKeys: ["ABCD2345", "ABCD2346"],
            possibleMetadataMatchOverrides: [],
          });
          expect(
            (await advanceSourceImport({ root, operationId: "zotero", zotero }, observer)).state,
          ).toBe("running");
          const completed = await advanceSourceImport(
            { root, operationId: "zotero", zotero },
            observer,
          );
          expect(completed.items.map((item) => item.state)).toEqual(["imported", "failed"]);
          expect(f.events.map((event) => event.name)).toEqual([
            "scient.operation.started",
            "scient.operation.completed",
            "scient.operation.started",
            "scient.operation.failed",
          ]);
          expect(encodeJson(f.events)).not.toMatch(/PRIVATE|private|ABCD|sourceKey|\.pdf/u);
        });
      }),
  );

  it("keeps the exact product result/error and execution count even when observers throw", async () => {
    const result = { private: privateMarker };
    const failure = new Error(privateMarker);
    let runs = 0;
    const observers: SourceImportObserver[] = [
      async () => {
        throw new Error("start failed");
      },
      async () => async () => {
        throw new Error("finish failed");
      },
    ];
    for (const observer of observers) {
      expect(
        await observeSourceImport(
          observer,
          async () => {
            runs += 1;
            return result;
          },
          () => "imported",
        ),
      ).toBe(result);
      await expect(
        observeSourceImport(
          observer,
          async () => {
            runs += 1;
            throw failure;
          },
          () => "imported",
        ),
      ).rejects.toBe(failure);
    }
    expect(runs).toBe(4);
  });
});
