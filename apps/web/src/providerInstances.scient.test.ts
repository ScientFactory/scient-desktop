import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { resolveComposerProviderSelection } from "./components/ChatView.logic";
import {
  deriveProviderInstanceEntries,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  shouldShowInstanceBadge,
} from "./providerInstances";

function provider(input: {
  provider: ProviderDriverKind;
  instanceId: string;
  enabled?: boolean;
  availability?: ServerProvider["availability"];
  displayName?: string;
  accentColor?: string;
  status?: ServerProvider["status"];
  models?: ServerProvider["models"];
  supportsTextGeneration?: boolean;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: input.provider,
    ...(input.supportsTextGeneration === undefined
      ? {}
      : { supportsTextGeneration: input.supportsTextGeneration }),
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    enabled: input.enabled ?? true,
    installed: true,
    version: null,
    status: input.status ?? "ready",
    ...(input.availability ? { availability: input.availability } : {}),
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: input.models ?? [],
    slashCommands: [],
    skills: [],
  };
}

describe("the automatic provider for a new chat", () => {
  const settings = { providerInstances: {}, projectSettingsOverrides: {} } as never;
  const model = (slug: string) =>
    ({ slug, name: slug, isCustom: false, capabilities: null }) as ServerProvider["models"][number];
  const scient = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
    ...provider({
      provider: ProviderDriverKind.make("scient"),
      instanceId: "scient",
      status: "warning",
    }),
    auth: { status: "unknown", required: false },
    ...overrides,
  });
  const codex = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
    ...provider({
      provider: ProviderDriverKind.make("codex"),
      instanceId: "codex",
      models: [model("gpt-6.2-sol")],
    }),
    ...overrides,
  });
  // The composer and the new-thread default choose separately, so each case checks both.
  const automatic = (
    providers: ReadonlyArray<ServerProvider>,
    input: {
      readonly candidate?: ProviderInstanceId;
      readonly lockedProvider?: ProviderDriverKind;
      readonly settings?: never;
    } = {},
  ) =>
    resolveComposerProviderSelection({
      entries: providerInstanceEntriesFor(providers, input.settings ?? settings, null),
      candidateInstanceIds: [input.candidate],
      lockedProvider: input.lockedProvider ?? null,
      lockedInstanceId: null,
    }).selectedProviderEntry?.instanceId;
  const projectDefault = (
    providers: ReadonlyArray<ServerProvider>,
    projectSettings: never = settings,
  ) => resolveProjectDefaultProviderModelSelection(providers, projectSettings, null);

  it("uses a provider that can answer when Scient has no model", () => {
    expect(automatic([scient(), codex()])).toBe("codex");
    expect(projectDefault([scient(), codex()])).toEqual({
      instanceId: "codex",
      model: "gpt-6.2-sol",
    });
  });

  it("uses Scient when several providers can answer", () => {
    const ready = scient({ status: "ready", models: [model("local/llama")] });
    expect(automatic([codex(), ready])).toBe("scient");
    expect(projectDefault([codex(), ready])?.instanceId).toBe("scient");
  });

  it("keeps Scient as the place to set up when nothing can answer", () => {
    const failed = codex({ status: "error", models: [] });
    expect(automatic([scient(), failed])).toBe("scient");
    expect(projectDefault([scient(), failed])).toBeNull();
  });

  it("uses a ready provider while Scient's first check runs, then Scient once it can answer", () => {
    const loading = scient({ probePending: true });
    expect(automatic([loading, codex()])).toBe("codex");
    expect(projectDefault([loading, codex()])?.instanceId).toBe("codex");

    const ready = scient({ status: "ready", models: [model("local/llama")] });
    expect(automatic([ready, codex()])).toBe("scient");
    expect(projectDefault([ready, codex()])?.instanceId).toBe("scient");
  });

  it("skips a provider whose models are all hidden", () => {
    const ready = scient({ status: "ready", models: [model("local/llama")] });
    const hidden = {
      providerInstances: {},
      projectSettingsOverrides: {},
      providerModelPreferences: { scient: { hiddenModels: ["local/llama"], modelOrder: [] } },
    } as never;
    expect(automatic([ready, codex()], { settings: hidden })).toBe("codex");
    expect(projectDefault([ready, codex()], hidden)?.instanceId).toBe("codex");

    // A configured custom model is offered even when built-ins are hidden.
    const withCustom = {
      providerInstances: {
        scient: { driver: "scient", enabled: true, config: { customModels: ["lab/custom"] } },
      },
      projectSettingsOverrides: {},
      providerModelPreferences: { scient: { hiddenModels: ["local/llama"], modelOrder: [] } },
    } as never;
    const custom = scient({
      status: "ready",
      models: [model("local/llama"), { ...model("lab/custom"), isCustom: true }],
    });
    expect(automatic([custom, codex()], { settings: withCustom })).toBe("scient");
    expect(projectDefault([custom, codex()], withCustom)).toEqual({
      instanceId: "scient",
      model: "lab/custom",
    });

    // A deleted custom model lingering in a stale snapshot is absent from the picker and skipped.
    const staleCustom = scient({
      status: "ready",
      models: [{ ...model("lab/deleted"), isCustom: true }],
    });
    expect(automatic([staleCustom, codex()])).toBe("codex");
    expect(projectDefault([staleCustom, codex()])?.instanceId).toBe("codex");

    // When filtering leaves no visible model on the only provider, keep it for setup with no default model.
    expect(automatic([ready], { settings: hidden })).toBe("scient");
    expect(projectDefault([ready], hidden)).toBeNull();
  });

  it("uses a model that is not hidden", () => {
    const hidden = {
      providerInstances: {},
      projectSettingsOverrides: {},
      providerModelPreferences: { scient: { hiddenModels: ["local/first"], modelOrder: [] } },
    } as never;
    const ready = scient({
      status: "ready",
      models: [model("local/first"), model("local/second")],
    });
    expect(projectDefault([ready, codex()])?.model).toBe("local/first");
    expect(projectDefault([ready, codex()], hidden)).toEqual({
      instanceId: "scient",
      model: "local/second",
    });

    // Saved model order ranks the automatic default just as the picker does.
    const ordered = {
      providerInstances: {},
      projectSettingsOverrides: {},
      providerModelPreferences: {
        scient: { hiddenModels: [], modelOrder: ["local/second", "local/first"] },
      },
    } as never;
    expect(projectDefault([ready, codex()], ordered)).toEqual({
      instanceId: "scient",
      model: "local/second",
    });
  });

  it("skips a Scient that is turned off", () => {
    const off = {
      providerInstances: { scient: { driver: "scient", enabled: false } },
      projectSettingsOverrides: {},
    } as never;
    const ready = scient({ status: "ready", models: [model("local/llama")] });
    expect(automatic([ready, codex()], { settings: off })).toBe("codex");
    expect(projectDefault([ready, codex()], off)?.instanceId).toBe("codex");
  });

  it("keeps a chosen provider and a started thread's provider", () => {
    const candidate = ProviderInstanceId.make("scient");
    const lockedProvider = ProviderDriverKind.make("scient");
    expect(automatic([scient(), codex()], { candidate })).toBe("scient");
    expect(automatic([scient(), codex()], { lockedProvider })).toBe("scient");
  });
});

describe("shouldShowInstanceBadge", () => {
  // regression: 49fc8e0623 feat(providers): add native Pi integration (#245)
  it("does not badge a single instance or count other drivers", () => {
    const entries = deriveProviderInstanceEntries([
      provider({ provider: ProviderDriverKind.make("pi"), instanceId: "pi" }),
      provider({ provider: ProviderDriverKind.make("droid"), instanceId: "droid" }),
    ]);
    expect(shouldShowInstanceBadge(entries[0]!, [entries[0]!])).toBe(false);
    expect(shouldShowInstanceBadge(entries[0]!, entries)).toBe(false);
  });
});
