import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import {
  buildServerProvider,
  retainUnavailableAgentModels as retainWithAccounts,
} from "@t3tools/provider-core/server/snapshotProbe";

import { mergeProviderSnapshot } from "./ProviderRegistry.ts";

const retainUnavailableAgentModels = (previous: ServerProvider, next: ServerProvider) =>
  retainWithAccounts(previous, next, previous.connection?.accounts);
const model = (slug: string): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
});
const snapshot = (
  models: ReadonlyArray<ServerProviderModel>,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  ...buildServerProvider({
    presentation: { displayName: "Test" },
    enabled: true,
    checkedAt: "2026-10-02T00:00:00Z",
    models,
    probe: { installed: true, version: "18.2.8", status: "ready", auth: { status: "unknown" } },
  }),
  instanceId: ProviderInstanceId.make("omp"),
  driver: ProviderDriverKind.make("omp"),
  ...overrides,
});

const account = (id: string, emails: ReadonlyArray<string> | undefined) => ({
  id,
  name: id,
  kind: "account" as const,
  connected: emails !== undefined,
  canDisconnect: emails !== undefined,
  ...(emails === undefined ? {} : { emails }),
});

describe("native agent catalog refresh", () => {
  it.each(["omp", "pi", "scient"])(
    "retains removed %s models for Settings and clears their default",
    (kind) => {
      const identity = {
        driver: ProviderDriverKind.make(kind),
        instanceId: ProviderInstanceId.make(kind),
      };
      const previous = snapshot(
        [{ ...model("anthropic/claude"), isDefault: true }, model("local/model")],
        identity,
      );
      const refreshed = retainUnavailableAgentModels(
        previous,
        snapshot([model("local/model")], identity),
      );
      expect(refreshed.models).toHaveLength(2);
      expect(refreshed.models[1]).toMatchObject({
        slug: "anthropic/claude",
        isDefault: false,
        unavailableReason: expect.any(String),
      });
      const recovered = retainUnavailableAgentModels(refreshed, previous);
      expect(recovered.models).toEqual(previous.models);
    },
  );
  it("does not keep offering an agent whose last model went away", () => {
    const identity = {
      driver: ProviderDriverKind.make("scient"),
      instanceId: ProviderInstanceId.make("scient"),
    };
    const previous = snapshot([model("ollama/llama"), model("ollama/qwen")], identity);
    const next = snapshot([], {
      ...identity,
      status: "warning",
      auth: { status: "unknown", required: false },
    });
    const emptied = mergeProviderSnapshot(previous, retainUnavailableAgentModels(previous, next));
    expect(emptied.models).toHaveLength(2);
    expect(emptied.modelsRetained).toBeUndefined();
  });
  it("does not infer a denial from a failed probe", () => {
    const previous = snapshot([model("anthropic/claude")]);
    expect(
      retainUnavailableAgentModels(previous, snapshot([], { status: "error", version: null }))
        .models,
    ).toEqual(previous.models);
  });
  it("clears remembered models after a confirmed runtime version change", () => {
    const next = snapshot([], { version: "18.3.1" });
    expect(retainUnavailableAgentModels(snapshot([model("local/model")]), next)).toBe(next);
  });
  it("does not carry access state between instances or across drivers", () => {
    const previous = snapshot([model("anthropic/claude")]);
    for (const overrides of [
      { instanceId: ProviderInstanceId.make("omp_work") },
      { driver: ProviderDriverKind.make("codex") },
    ]) {
      const next = snapshot([], overrides);
      expect(retainUnavailableAgentModels(previous, next)).toBe(next);
    }
  });
  it.each([
    {
      change: "another account",
      before: ["old@example.org"],
      now: ["new@example.org"],
      kept: false,
    },
    {
      change: "a sign-out, then a sign-in",
      before: undefined,
      now: ["new@example.org"],
      kept: false,
    },
    { change: "an added account", before: ["a@x.org"], now: ["a@x.org", "b@x.org"], kept: false },
    {
      change: "the same accounts",
      before: ["a@x.org", "b@x.org"],
      now: ["B@x.org", "a@x.org"],
      kept: true,
    },
    { change: "a sign-out", before: ["old@example.org"], now: undefined, kept: true },
  ])("after $change, keeps a removed model of that account: $kept", ({ before, now, kept }) => {
    const signedIn = (
      emails: ReadonlyArray<string> | undefined,
      models: ReadonlyArray<ServerProviderModel>,
    ) =>
      snapshot(models, {
        driver: ProviderDriverKind.make("scient"),
        connection: {
          methods: [],
          canDisconnect: false,
          operation: null,
          accounts: [account("openai-codex", emails), account("anthropic", ["same@example.org"])],
        },
      });
    const refreshed = retainUnavailableAgentModels(
      signedIn(before, [model("openai-codex/old-plan"), model("anthropic/retired")]),
      signedIn(now, [model("openai-codex/current")]),
    );
    expect(refreshed.models.map((entry) => entry.slug)).toEqual([
      "openai-codex/current",
      ...(kept ? ["openai-codex/old-plan"] : []),
      // Another account's removed model is still explained.
      "anthropic/retired",
    ]);
  });
});
