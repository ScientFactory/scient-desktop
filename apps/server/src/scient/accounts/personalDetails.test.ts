import { PrivateSignIns } from "./agent/PrivateSignIns.ts";
import { it, expect } from "@effect/vitest";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { AccountsService } from "./AccountsService.ts";
import { accountAgentOperations } from "./agent/AccountAgentService.ts";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { EnvironmentId, ThreadId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { DetailFields } from "@t3tools/contracts/scient/accounts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { makeHarness, memoryStore } from "./Accounts.testkit.ts";

const project = ProjectId.make("study");
const fields: DetailFields = {
  kind: "email",
  label: "Campus",
  cards: ["Research", "Work"],
  purpose: "Thesis",
  projects: [project],
  accounts: [],
  profiles: [],
};
const first = {
  action: "save",
  revision: "empty",
  fields,
  value: Redacted.make("one@study.example"),
} as const;

it.effect(
  "seals both labels and values, survives restart and rejects stale reveals, saves and deletes",
  () =>
    Effect.gen(function* () {
      const storage = memoryStore();
      const a = (yield* makeHarness({ storage })).service.personalDetails!;
      const saved = yield* a.run(first);
      const id = saved.items[0]!.id;
      const bytes = storage.blobs.get("personal-details-v1")!;
      expect(bytes.length).toBeGreaterThan(32);
      for (const word of ["Campus", "one@study.example", "Thesis"])
        expect(new TextDecoder().decode(bytes)).not.toContain(word);
      expect(JSON.stringify(saved)).not.toContain("one@study.example");
      const b = (yield* makeHarness({ storage })).service.personalDetails!;
      expect(yield* b.run({ action: "list" })).toEqual(saved);
      const shown = yield* b.run({ action: "show", id, revision: saved.revision });
      expect(Redacted.value(shown.value!)).toBe("one@study.example");
      const updated = yield* b.run({
        ...first,
        id,
        revision: saved.revision,
        fields: { ...fields, projects: [] },
      });
      expect((yield* b.find(project, "campus")).count).toBe(0);
      for (const action of ["show", "remove"] as const)
        expect((yield* Effect.flip(b.run({ action, id, revision: saved.revision }))).reason).toBe(
          "conflict",
        );
      expect((yield* Effect.flip(b.run(first))).reason).toBe("conflict");
      expect(
        yield* b
          .run({ action: "remove", id, revision: updated.revision })
          .pipe(Effect.map((x) => x.items)),
      ).toEqual([]);
    }),
);
it.effect(
  "scopes project results, withholds ties, and refuses private grants and type changes",
  () =>
    Effect.gen(function* () {
      const book = (yield* makeHarness()).service.personalDetails!;
      const saved = yield* book.run(first);
      const next = yield* book.run({
        ...first,
        revision: saved.revision,
        fields: { ...fields, purpose: "Billing", label: "Office" },
        value: Redacted.make("two@office.example"),
      });
      expect((yield* book.find(ProjectId.make("other"), "email")).count).toBe(0);
      expect((yield* book.find(project, "email legal")).count).toBe(0);
      const tie = yield* book.find(project, "email");
      expect(tie.count).toBe(2);
      expect(JSON.stringify(tie)).not.toContain("@");
      expect((yield* book.find(project, "thesis email")).matches[0]?.value).toBe(
        "one@study.example",
      );
      for (const kind of ["private", "signature", "id"] as const) {
        const bad = yield* Effect.flip(
          book.run({ ...first, fields: { ...fields, kind }, revision: next.revision }),
        );
        expect(bad.reason).toBe("invalid-input");
      }
      const id = yield* book.run({
        ...first,
        revision: next.revision,
        fields: { ...fields, kind: "id", projects: [], label: "Identity" },
        value: Redacted.make("123456"),
      });
      expect((yield* book.find(project, "identity")).matches).toEqual([]);
      expect(
        (yield* Effect.flip(
          book.run({ action: "save", id: id.items[2]!.id, revision: id.revision, fields }),
        )).reason,
      ).toBe("invalid-input");
    }),
);
it.effect("serializes two first writes and never silently replaces a damaged book", () =>
  Effect.gen(function* () {
    const { service, blobs } = yield* makeHarness();
    const book = service.personalDetails!;
    const results = yield* Effect.all(
      [Effect.result(book.run(first)), Effect.result(book.run(first))],
      { concurrency: 2 },
    );
    expect(results.map((result) => result._tag).sort()).toEqual(["Failure", "Success"]);
    blobs.set("personal-details-v1", new Uint8Array(12));
    yield* Effect.flip(book.run(first));
    expect(blobs.get("personal-details-v1")).toEqual(new Uint8Array(12));
  }),
);

it.effect(
  "the agent can resolve a tie by id only while the project grant is active, including scheduled runs",
  () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      const store = service.personalDetails!;
      const saved = yield* store.run(first);
      const row = saved.items[0]!;
      const second = yield* store.run({
        ...first,
        revision: saved.revision,
        fields: { ...fields, purpose: "Thesis forms" },
      });
      const call = (
        input: { id?: string; query?: string; field?: string; task?: string },
        projectId = project,
      ) =>
        accountAgentOperations.scient_personal_details(input).pipe(
          Effect.provideService(AccountsService, service),
          Effect.provideService(AgentInvocationContext, {
            environmentId: EnvironmentId.make("example"),
            threadId: ThreadId.make("example"),
            providerSessionId: "example",
            providerInstanceId: ProviderInstanceId.make("codex"),
            capabilities: new Set(["accounts"] as const),
            issuedAt: 0,
          }),
          Effect.provideService(ProjectionStoreV2, {
            getThreadRecords: () =>
              Effect.succeed({
                thread: { projectId },
                runs: [{ id: "run", status: "running", userMessageId: "message" }],
                messages: [{ id: "message", scheduledTaskId: "scheduled" }],
              }),
          } as never),
        );
      expect((yield* call({ field: "Email" })).matches[0]?.value).toBeUndefined();
      for (const field of ["Passport number", "Signature"])
        expect(yield* call({ field })).toEqual({ count: 0, matches: [], reason: "manual" });
      expect((yield* call({ field: "Supervisor email" })).reason).toBe("purpose_mismatch");
      expect((yield* call({ field: "Email" }, ProjectId.make("other"))).reason).toBe(
        "none_shared_here",
      );
      const ties = yield* call({ query: "my campus email" });
      expect(ties.count).toBe(2);
      expect(ties.matches[0]?.value).toBeUndefined();
      expect((yield* call({ id: row.id })).matches[0]?.value).toBe("one@study.example");
      expect((yield* call({ id: row.id }, ProjectId.make("elsewhere"))).count).toBe(0);
      const revoked = yield* store.run({
        action: "save",
        revision: saved.revision,
        version: row.version,
        id: row.id,
        fields: { ...fields, projects: [] },
      });
      expect((yield* call({ field: "Supervisor email" })).matches).toEqual([]);
      expect((yield* call({ field: "Thesis email" })).matches[0]?.value).toBe("one@study.example");
      expect(revoked.items[1]).toEqual(second.items[1]);
      expect((yield* call({ id: row.id })).count).toBe(0);
      yield* service.setAgentAccess(false);
      expect((yield* Effect.flip(call({}))).reason).toBe("denied");
    }),
);

it.effect(
  "preferences are scoped to site, profile and field, survive edits and never override revocation",
  () =>
    Effect.gen(function* () {
      const book = (yield* makeHarness()).service.personalDetails!;
      const place = {
        origin: "https://register.example",
        kind: "email" as const,
        label: "Email",
        profileId: "main",
      };
      const saved = yield* book.run(first);
      const id = saved.items[0]!.id;
      const remembered = yield* book.run({
        action: "remember",
        place,
        id,
        revision: saved.revision,
      });
      for (const override of [
        { profileId: "work" },
        { origin: "https://other.example" },
        { label: "Billing email" },
      ])
        expect(
          (yield* book.run({ action: "suggest", place: { ...place, ...override } })).preferred,
        ).toBeUndefined();
      const edited = yield* book.run({
        ...first,
        revision: remembered.revision,
        id,
        fields: { ...fields, projects: [] },
      });
      expect((yield* book.run({ action: "suggest", place })).preferred).toBe(id);
      expect(
        (yield* book.find(project, "", {
          suggestion: { place, hint: { label: "Email" }, context: { ...place, accounts: [] } },
        })).count,
      ).toBe(0);
      expect(
        (yield* Effect.flip(
          book.run({ action: "remember", place, id, revision: remembered.revision }),
        )).reason,
      ).toBe("conflict");
      yield* book.run({ action: "remove", id, revision: edited.revision });
      expect((yield* book.run({ action: "suggest", place })).preferred).toBeUndefined();
    }),
);
it("holds ordinary viewers back until a proven no-write or close", () => {
  const state = new PrivateSignIns();
  const view = state.ordinaryView("tab");
  expect(state.holdDetails("tab", "attempt")).toBe(true);
  expect(view?.signal.aborted).toBe(true);
  expect(state.ordinaryView("tab")).toBeUndefined();
  state.releaseDetails("tab", "other");
  expect(state.protected("tab")).toBe(true);
  state.releaseDetails("tab", "attempt");
  expect(state.protected("tab")).toBe(false);
  state.holdDetails("tab", "first");
  state.holdDetails("tab", "next");
  state.releaseDetails("tab", "next");
  expect(state.protected("tab")).toBe(true);
  state.releaseDetails("tab");
  expect(state.protected("tab")).toBe(false);
});
