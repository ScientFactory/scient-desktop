// oxlint-disable effecttsgo/node-builtin-import -- Agent Zotero import operation IDs use the system CSPRNG.
import * as NodeCrypto from "node:crypto";

import {
  zoteroGroupIdOfLibrary,
  zoteroGroupLibraryId,
  type ScientSourceZoteroRefreshField,
  type ZoteroConnection,
  type ZoteroGroup,
  type ZoteroImportScope,
  notBroughtAmount,
  notBroughtName,
  summarizeNotBrought,
} from "@scientfactory/scient-sources";
import { listScientSourceRecords } from "@scientfactory/scient-sources/store";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { makeSourceImportAnalytics } from "../../../telemetry/SourceImportAnalytics.ts";
import {
  advanceSourceImport,
  beginZoteroImport,
  beginZoteroScopedImport,
  continueZoteroImportRun,
  inspectZoteroConnection,
  listZoteroCollections,
  listZoteroLibrary,
} from "../../../scient/sources/ScientSourcesCoordinator.ts";
import { zoteroKeyLookup } from "../../../scient/sources/ZoteroAccountKey.ts";
import {
  listZoteroGroups,
  ZoteroTransports,
  type ZoteroAccess,
} from "../../../scient/sources/ZoteroConnections.ts";
import {
  refreshZoteroSources,
  safeZoteroMessage,
  sendSourcesToZotero,
} from "../../../scient/sources/ZoteroSync.ts";
import type { ScientSourcesStore } from "../../../scient/sources/SourcesBackend.ts";
import { ScientSourcesOutsideCall } from "./outside.ts";
import {
  projectPinsByLibraryId,
  refreshProjectAfterLibraryChange,
  resolveLibrarySourceId,
} from "../../../scient/sources/LibraryProjectSources.ts";
import { readSourceImportParts } from "@scientfactory/scient-sources/store";
import { libraryImportPinInstance } from "../../../scient/sources/LibraryImportPins.ts";
import { resolveScientSourcesProject, resolveScientSourcesStore } from "./handlers.ts";
import { ScientSourcesToolError } from "./tools.ts";

const MAX_COLLECTIONS_SHOWN = 1_000;

const agentGroups = (groups: ReadonlyArray<ZoteroGroup>) =>
  groups.map((group) => ({ id: group.groupId, name: group.name, canWrite: group.canWrite }));

const zoteroAttempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new ScientSourcesToolError({ code: "operation-failed", message: safeZoteroMessage(cause) }),
  });

/**
 * The store and the Zotero access this agent has, following the Accounts switches of its own
 * project: naming another project never borrows a key that project alone may use.
 */
const agentZotero = Effect.fn("ScientSourcesToolkit.zoteroAccess")(function* (
  access: "read" | "write",
  target: { readonly libraryId?: string; readonly projectId?: string } = {},
) {
  const store = yield* resolveScientSourcesStore(access, target);
  const { projectId } = yield* resolveScientSourcesProject();
  const zotero: ZoteroAccess = {
    ...(yield* ZoteroTransports),
    webKey: yield* zoteroKeyLookup({ actor: "agent", projectId: ProjectId.make(projectId) }),
  };
  return { store, root: store.store, zotero };
});

/**
 * The library records a call names, by library ID or by this project's source ID; with none
 * named, the records this project pins. A project store keeps the IDs as given.
 */
const librarySourceIds = (
  store: ScientSourcesStore,
  sourceIds: ReadonlyArray<string> | undefined,
) =>
  zoteroAttempt(async () => {
    if (store.kind !== "library") return sourceIds;
    if (!sourceIds) return [...(await projectPinsByLibraryId(store)).keys()];
    return Promise.all(
      sourceIds.map(
        async (sourceId) => (await resolveLibrarySourceId(store, sourceId)) ?? sourceId,
      ),
    );
  });

const readyConnection = Effect.fn("ScientSourcesToolkit.zoteroReady")(function* (
  zotero: ZoteroAccess,
  connection: ZoteroConnection | undefined,
) {
  const status = yield* zoteroAttempt(() =>
    inspectZoteroConnection({ zotero, ...(connection ? { connection } : {}) }),
  );
  if (status.state !== "ready") {
    return yield* new ScientSourcesToolError({ code: "operation-failed", message: status.message });
  }
  return status.connection ?? "local";
});

export const browseZoteroForInvocation = Effect.fn("ScientSourcesToolkit.zoteroBrowse")(
  function* (input: {
    readonly connection?: ZoteroConnection;
    readonly library?: string;
    readonly collectionKey?: string;
    readonly includeSubcollections?: boolean;
    readonly query?: string;
    readonly start?: number;
    readonly limit?: number;
  }) {
    const { store, root, zotero } = yield* agentZotero("read");
    const status = yield* zoteroAttempt(() =>
      inspectZoteroConnection({
        zotero,
        ...(input.connection ? { connection: input.connection } : {}),
      }),
    );
    if (status.state !== "ready") {
      return {
        state: status.state,
        connection: status.connection ?? null,
        canWrite: false,
        message: status.message,
        groups: [],
        collections: [],
        items: [],
        total: 0,
        nextStart: null,
      };
    }
    const connection = status.connection ?? "local";
    if (status.myLibrary === false && !input.library) {
      const groups = yield* zoteroAttempt(() => listZoteroGroups(zotero, connection));
      return {
        state: status.state,
        connection,
        canWrite: false,
        message:
          "The Zotero key in Accounts cannot read My Library. Pass `library` with a group id from `groups`.",
        groups: agentGroups(groups),
        collections: [],
        items: [],
        total: 0,
        nextStart: null,
      };
    }
    const scope: ZoteroImportScope = input.collectionKey
      ? {
          kind: "collection",
          collectionKey: input.collectionKey,
          includeSubcollections: input.includeSubcollections ?? true,
        }
      : { kind: "library" };
    const library = input.library ? { groupId: input.library } : {};
    const [groups, collections, page, records] = yield* zoteroAttempt(() =>
      Promise.all([
        listZoteroGroups(zotero, connection).catch(() => []),
        listZoteroCollections({ connection, ...library, zotero }),
        listZoteroLibrary({
          scope,
          query: input.query ?? "",
          start: input.start ?? 0,
          limit: Math.min(50, Math.max(1, input.limit ?? 25)),
          connection,
          ...library,
          zotero,
        }),
        // A read on a computer with no library yet has nothing imported.
        store.kind === "library" && !store.exists ? [] : listScientSourceRecords(root),
      ]),
    );
    // Item keys repeat across libraries, so a key counts as imported only from its own one.
    const libraryOf = (libraryId: string) =>
      zoteroGroupIdOfLibrary(libraryId) ? libraryId : "user";
    const imported = new Map(
      records.flatMap((record) =>
        record.externalReferences
          .filter((reference) => reference.system === "zotero")
          .map(
            (reference) =>
              [`${libraryOf(reference.libraryId)}\0${reference.itemKey}`, record.sourceId] as const,
          ),
      ),
    );
    const browsed = input.library ? zoteroGroupLibraryId(input.library) : "user";
    return {
      state: status.state,
      connection,
      canWrite: status.canWrite ?? false,
      message: status.message,
      groups: agentGroups(groups),
      collections: collections.collections.slice(0, MAX_COLLECTIONS_SHOWN).map((collection) => ({
        key: collection.key,
        name: collection.name,
        parentKey: collection.parentCollectionKey,
      })),
      items: page.items.map((item) => {
        const creator = item.creators[0];
        return {
          itemKey: item.sourceKey,
          type: item.type,
          title: item.title,
          creator: creator?.familyName ?? creator?.literalName ?? creator?.givenName ?? null,
          issuedYear: item.issuedYear,
          doi: item.identifiers.find((identifier) => identifier.scheme === "doi")?.value ?? null,
          pdfCount: item.pdfAttachmentCount,
          sourceId: imported.get(`${browsed}\0${item.sourceKey}`) ?? null,
        };
      }),
      total: page.total,
      nextStart: page.hasMore ? page.nextStart : null,
    };
  },
);

export const importZoteroForInvocation = Effect.fn("ScientSourcesToolkit.zoteroImport")(
  function* (input: {
    readonly connection?: ZoteroConnection;
    readonly library?: string;
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly itemKeys?: ReadonlyArray<string>;
    readonly collectionKey?: string;
    readonly includeSubcollections?: boolean;
    readonly all?: boolean;
    /** Goes on with a collection or library too large for one call. */
    readonly runId?: string;
    readonly possibleMetadataMatchOverrides?: ReadonlyArray<string>;
    /** Library mode: false brings the items into the library without pinning them here. */
    readonly pin?: boolean;
  }) {
    const choices = [
      input.itemKeys !== undefined,
      input.collectionKey !== undefined,
      input.all === true,
      input.runId !== undefined,
    ];
    if (choices.filter(Boolean).length !== 1) {
      return yield* new ScientSourcesToolError({
        code: "operation-failed",
        message: "Pass exactly one of itemKeys, collectionKey, all or runId.",
      });
    }
    const { store, root, zotero } = yield* agentZotero("write", input);
    const { runId, itemKeys } = input;
    // The run's record decides where its papers go; a call that names another place is refused
    // before anything is brought, rather than answered as if they had gone there.
    const outside = yield* ScientSourcesOutsideCall;
    const named = input.projectId !== undefined || input.libraryId !== undefined;
    if (runId !== undefined && store.kind === "library" && (named || outside)) {
      const [begun] = yield* zoteroAttempt(() => readSourceImportParts(root, runId));
      const here = yield* zoteroAttempt(() => libraryImportPinInstance(store.library, store.root));
      // An outside client names a project on every call, so for papers going to My Library alone
      // that name asks for nothing.
      const asked = named || begun?.pinInstanceId !== undefined;
      if (begun && asked && begun.pinInstanceId !== here) {
        return yield* new ScientSourcesToolError({
          code: "operation-failed",
          message: begun.pinInstanceId
            ? "This import adds to another project or sublibrary. Pass the one it began in."
            : "This import adds to My Library only. Pass only the runId, then pin the papers.",
        });
      }
    }
    // A run's own record says which Zotero library it reads and how.
    const connection =
      runId === undefined ? yield* readyConnection(zotero, input.connection) : undefined;
    const library = input.library ? { groupId: input.library } : {};
    const pin = store.kind === "library" && input.pin !== false ? { pinInto: store.root } : {};
    const { operationId } = yield* zoteroAttempt(() =>
      runId !== undefined
        ? continueZoteroImportRun({ root, runId, zotero })
        : itemKeys
          ? beginZoteroImport({
              root,
              operationId: `agent_zotero_${NodeCrypto.randomUUID()}`,
              itemKeys,
              possibleMetadataMatchOverrides: (input.possibleMetadataMatchOverrides ?? []).filter(
                (key) => itemKeys.includes(key),
              ),
              ...(connection ? { connection } : {}),
              ...library,
              actor: "agent",
              ...pin,
            })
          : beginZoteroScopedImport({
              root,
              operationId: `agent_zotero_${NodeCrypto.randomUUID()}`,
              scope: input.collectionKey
                ? {
                    kind: "collection",
                    collectionKey: input.collectionKey,
                    includeSubcollections: input.includeSubcollections ?? true,
                  }
                : { kind: "library" },
              ...(connection ? { connection } : {}),
              ...library,
              actor: "agent",
              zotero,
              ...pin,
            }),
    );
    const observeImport = yield* makeSourceImportAnalytics("agent");
    const operation = yield* zoteroAttempt(async () => {
      let current = await advanceSourceImport({ root, operationId, zotero }, observeImport);
      for (let step = 0; step <= current.items.length; step += 1) {
        if (
          current.state !== "running" ||
          !current.items.some((item) => item.state === "pending")
        ) {
          break;
        }
        current = await advanceSourceImport({ root, operationId, zotero }, observeImport);
      }
      return current;
    });
    const count = (state: string) => operation.items.filter((item) => item.state === state).length;
    const notBrought = summarizeNotBrought(operation).map((line) => ({
      what: notBroughtName(line),
      amount: notBroughtAmount(line),
    }));
    return {
      imported: count("imported"),
      skipped: count("skipped"),
      failed: count("failed"),
      // A part of a large import names only what needs a look; the counts say the rest.
      items: (operation.run
        ? operation.items.filter((item) => item.state !== "imported")
        : operation.items
      ).map((item) => ({
        itemKey: item.itemKey,
        outcome: item.state,
        ...(item.duplicateKind ? { duplicate: item.duplicateKind } : {}),
        sourceId: item.sourceId,
        message:
          item.state === "failed" ? safeZoteroMessage(new Error(item.message ?? "")) : item.message,
      })),
      ...(notBrought.length > 0 ? { notBrought } : {}),
      // A person who stopped the import is not overruled by going on: no runId then.
      ...(operation.run && operation.run.remaining > 0 && operation.state !== "cancelled"
        ? { remaining: operation.run.remaining, runId: operation.run.runId }
        : {}),
    };
  },
);

export const refreshZoteroForInvocation = Effect.fn("ScientSourcesToolkit.zoteroRefresh")(
  function* (input: {
    readonly sourceIds?: ReadonlyArray<string>;
    readonly connection?: ZoteroConnection;
    readonly useZotero?: ReadonlyArray<ScientSourceZoteroRefreshField>;
    readonly keepLocal?: ReadonlyArray<ScientSourceZoteroRefreshField>;
    readonly olderCopy?: boolean;
  }) {
    const { store, root, zotero } = yield* agentZotero("write");
    const sourceIds = yield* librarySourceIds(store, input.sourceIds);
    // Named sources are refreshed as asked; otherwise every Zotero source (of this project).
    const which = !sourceIds ? {} : input.sourceIds ? { sourceIds } : { among: sourceIds };
    const result = yield* zoteroAttempt(() =>
      refreshZoteroSources({
        root,
        ...which,
        ...(input.connection ? { connection: input.connection } : {}),
        choices: {
          useZotero: new Set(input.useZotero ?? []),
          keepLocal: new Set(input.keepLocal ?? []),
          olderCopy: input.olderCopy === true,
        },
        actor: "agent",
        zotero,
      }),
    );
    if (store.kind === "library") {
      const changed = result.items.flatMap((item) =>
        item.outcome === "updated" ? [item.sourceId] : [],
      );
      // The refresh has landed; a snapshot that fails here is refreshed by the next write.
      yield* Effect.promise(() =>
        refreshProjectAfterLibraryChange(store, changed, "agent").catch(() => undefined),
      );
    }
    const listed = result.items.filter(
      (item) =>
        item.outcome !== "unchanged" || item.conflicts.length > 0 || item.notBrought !== undefined,
    );
    return {
      connection: result.connection,
      unchanged: result.items.length - listed.length,
      items: listed,
    };
  },
);

export const sendToZoteroForInvocation = Effect.fn("ScientSourcesToolkit.zoteroSend")(
  function* (input: {
    readonly sourceIds: ReadonlyArray<string>;
    readonly library?: string;
    readonly pdfs?: boolean;
  }) {
    const { store, root, zotero } = yield* agentZotero("write");
    const sourceIds = (yield* librarySourceIds(store, input.sourceIds)) ?? input.sourceIds;
    return yield* zoteroAttempt(() =>
      sendSourcesToZotero({
        root,
        sourceIds,
        ...(input.library ? { groupId: input.library } : {}),
        ...(input.pdfs ? { pdfs: true } : {}),
        actor: "agent",
        zotero,
      }),
    );
  },
);
