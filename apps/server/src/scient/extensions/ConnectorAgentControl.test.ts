import { describe, expect, it } from "@effect/vitest";
import {
  type ConnectorAddInput,
  ConnectorId,
  type ConnectorSummary,
  type ConnectorUpdateInput,
  type DiscoverEntry,
} from "@t3tools/contracts/scient/extensions";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { VaultSecretRef } from "@t3tools/contracts/scient/secrets";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  addConnector,
  controlConnector,
  isScientConnector,
  listConnectors,
  matchConnector,
} from "./ConnectorAgentControl.ts";
import { ConnectorRuntime, ExtensionsDiscover } from "./ExtensionsServices.ts";

const PROJECT = ProjectId.make("project-a");
const OTHER_PROJECT = ProjectId.make("project-b");
const CLAUDE = ProviderInstanceId.make("claude");
const CODEX = ProviderInstanceId.make("codex");
const GMAIL_URL = "https://gmail.example/mcp";

const hosted = (
  serverName: string,
  overrides: Partial<ConnectorSummary> = {},
): ConnectorSummary => ({
  connectorId: ConnectorId.make(`con_${serverName.replaceAll("-", "_")}_fixture`),
  serverName,
  displayName: "Gmail",
  url: GMAIL_URL,
  source: { type: "url" },
  auth: { type: "none" },
  status: "connected",
  enabled: true,
  authRevision: 0,
  availability: { type: "all-projects" },
  createdAt: "2026-12-13T00:00:00.000Z",
  updatedAt: "2026-12-13T00:00:00.000Z",
  ...overrides,
});

const personal = hosted("gmail");
const work = hosted("gmail-work", { accountLabel: "Work" });

/** A runtime holding `connectors`, recording what the agent's calls asked of it. */
const runtimeWith = (connectors: ReadonlyArray<ConnectorSummary>) => {
  const adds: Array<ConnectorAddInput> = [];
  const updates: Array<ConnectorUpdateInput> = [];
  const layer = Layer.mock(ConnectorRuntime)({
    list: () => Effect.succeed({ connectors } as never),
    add: (input) => {
      adds.push(input);
      return Effect.succeed({
        connector: hosted(input.accountLabel === undefined ? "added" : "added-label", {
          displayName: input.displayName ?? "Added",
          ...(input.accountLabel === undefined ? {} : { accountLabel: input.accountLabel }),
          availability:
            input.projectId === undefined
              ? { type: "all-projects" }
              : { type: "projects", projectIds: [input.projectId] },
        }),
        nextStep: "ready",
      });
    },
    update: (input) => {
      updates.push(input);
      return Effect.succeed(undefined as never);
    },
    test: () => Effect.succeed({ outcome: "ok", tools: [] } as never),
  });
  return { layer, adds, updates };
};

const discoverWith = (entry: Partial<DiscoverEntry>) =>
  Layer.mock(ExtensionsDiscover)({
    entry: () =>
      Effect.succeed({
        name: "com.example/gmail",
        title: "Gmail",
        installable: true,
        remotes: [{ type: "streamable-http", url: GMAIL_URL }],
        ...entry,
      } as never),
    search: () => Effect.succeed({ entries: [] } as never),
  });

const noBrowser = () => Effect.succeed(false);

describe("which connector an agent's name picks out", () => {
  it("refuses a display name two accounts share, and reads an account label", () => {
    // regression: the first "Gmail" in the list was controlled, whichever account was meant.
    expect(matchConnector([personal, work], "Gmail", CLAUDE)).toMatchObject({
      type: "ambiguous",
      candidates: [{ serverName: "gmail" }, { serverName: "gmail-work" }],
    });
    expect(matchConnector([personal, work], "work", CLAUDE)).toMatchObject({
      type: "found",
      summary: { serverName: "gmail-work" },
    });
  });

  it("counts only this agent's connectors toward a shared name", () => {
    const codexOnly = hosted("gmail-work", { accountLabel: "Work", agents: [CODEX] });
    expect(matchConnector([personal, codexOnly], "Gmail", CLAUDE)).toMatchObject({
      type: "found",
      summary: { serverName: "gmail" },
    });
    expect(matchConnector([codexOnly], "Gmail", CLAUDE)).toMatchObject({ type: "hidden" });
    expect(matchConnector([codexOnly], "gmail-work", CLAUDE)).toMatchObject({ type: "hidden" });
    expect(matchConnector([personal], "Slack", CLAUDE)).toEqual({ type: "none" });
  });
});

it.effect("offers an agent what is named for its search before picks for the subject", () => {
  const entries = (prefix: string) =>
    Array.from({ length: 10 }, (_, index) => ({
      name: `${prefix}/${index}`,
      title: `${prefix} ${index}`,
      installable: true,
      remotes: [{ type: "streamable-http", url: `https://${prefix}.example/${index}` }],
    }));
  const found = (bySubject: boolean) =>
    listConnectors({ query: "genomics" }).pipe(
      Effect.map((listed) => ("found" in listed ? listed.found : []).map((row) => row.title)),
      Effect.provide(
        Layer.merge(
          runtimeWith([]).layer,
          Layer.mock(ExtensionsDiscover)({
            search: ({ scope }) => Effect.succeed({ entries: entries(scope), bySubject } as never),
          }),
        ),
      ),
    );
  return Effect.gen(function* () {
    expect((yield* found(false))[0]).toContain("curated");
    const subject = yield* found(true);
    expect(subject[0]).toContain("registry 0");
    expect(subject.filter((title) => title?.includes("curated"))).toHaveLength(5);
  });
});

describe("an agent controlling one of several accounts", () => {
  it.effect("changes nothing when the name fits two accounts", () => {
    const runtime = runtimeWith([personal, work]);
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(
        controlConnector({ connector: "Gmail", action: "off" }, noBrowser, {
          providerInstanceId: CLAUDE,
          projectId: PROJECT,
          worktreePath: null,
        }),
      );
      expect(refused.reason).toBe("invalid-input");
      expect(refused.message).toContain("gmail, gmail-work (Work)");
      expect(runtime.updates).toEqual([]);
      // A sign-in routed by name still knows the name is a Scient connector's.
      expect(yield* isScientConnector("Gmail")).toBe(true);
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect("changes exactly the account its server name names", () => {
    const runtime = runtimeWith([personal, work]);
    return Effect.gen(function* () {
      yield* controlConnector({ connector: "gmail-work", action: "off" }, noBrowser, {
        providerInstanceId: CLAUDE,
        projectId: PROJECT,
        worktreePath: null,
      });
      expect(runtime.updates).toEqual([{ connectorId: work.connectorId, enabled: false }]);
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect("leaves an account the project chose another over alone", () => {
    const withheld = hosted("gmail", { withheldIn: [PROJECT] });
    const runtime = runtimeWith([withheld, work]);
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(
        controlConnector({ connector: "gmail", action: "off" }, noBrowser, {
          providerInstanceId: CLAUDE,
          projectId: PROJECT,
          worktreePath: null,
        }),
      );
      expect(refused.message).toContain("isn't available in this chat's project");
      expect(runtime.updates).toEqual([]);
    }).pipe(Effect.provide(runtime.layer));
  });
});

describe("an agent adding a connector for this project or another account", () => {
  const location = { providerInstanceId: CLAUDE, projectId: PROJECT, worktreePath: null };

  it.effect("adds a command, leaving the keys it names for setup", () => {
    const runtime = runtimeWith([]);
    return Effect.gen(function* () {
      yield* addConnector({
        from: "npx",
        args: ["-y", "tracker-mcp"],
        values: { REGION: "eu", TRACKER_KEY: null },
        location,
      });
      expect(runtime.adds).toMatchObject([
        {
          target: {
            type: "local-command",
            command: "npx",
            args: ["-y", "tracker-mcp"],
            environment: [
              { name: "REGION", value: "eu", secret: false },
              { name: "TRACKER_KEY", value: "", secret: true },
            ],
          },
        },
      ]);
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect("asks for an address's key privately and sends the other headers as given", () => {
    const runtime = runtimeWith([]);
    const asked: unknown[] = [];
    const asks = {
      key: (request: unknown) => {
        asked.push(request);
        return Effect.succeed({ secretRef: VaultSecretRef.make("account:acc_1:token") });
      },
      signInApp: () => Effect.die("unused"),
    };
    return Effect.gen(function* () {
      yield* addConnector({
        from: GMAIL_URL,
        values: { "X-Org": "acme", "X-Api-Key": null },
        location,
        asks,
      });
      expect(asked).toMatchObject([{ site: "https://gmail.example", header: "X-Api-Key" }]);
      expect(runtime.adds).toMatchObject([
        {
          headers: [{ name: "X-Org", value: "acme", secret: false }],
          credential: { type: "bound", strategy: "header", headerName: "X-Api-Key" },
        },
      ]);
      const two = yield* Effect.flip(
        addConnector({ from: GMAIL_URL, values: { A: null, B: null }, location, asks }),
      );
      expect(two.message).toContain("one key");
      expect(runtime.adds).toHaveLength(1);
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect("adds for every project by default, as before", () => {
    const runtime = runtimeWith([]);
    return Effect.gen(function* () {
      const added = yield* addConnector({ from: GMAIL_URL, location, projectId: PROJECT });
      expect(runtime.adds).toHaveLength(1);
      expect(runtime.adds[0]).not.toHaveProperty("projectId");
      expect(added.message).toContain("on for every project");
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect("adds for the chat's own project only", () => {
    const runtime = runtimeWith([]);
    return Effect.gen(function* () {
      const added = yield* addConnector({
        from: GMAIL_URL,
        location,
        scope: "project",
        projectId: PROJECT,
      });
      expect(runtime.adds).toMatchObject([{ target: { type: "url" }, projectId: PROJECT }]);
      expect(added.message).not.toContain("every project");
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect("adds nothing for a project-only add in a chat without a project", () => {
    const runtime = runtimeWith([]);
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(
        addConnector({ from: GMAIL_URL, location: undefined, scope: "project" }),
      );
      expect(refused.reason).toBe("invalid-input");
      // regression guard: a missing project must not widen to every project.
      expect(runtime.adds).toEqual([]);
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect("adds a further account of a service already added, with its label", () => {
    const runtime = runtimeWith([personal]);
    return Effect.gen(function* () {
      const added = yield* addConnector({
        from: "com.example/gmail",
        location,
        projectId: PROJECT,
        scope: "project",
        accountLabel: "Work",
      });
      expect(runtime.adds).toMatchObject([
        { target: { type: "registry", url: GMAIL_URL }, accountLabel: "Work", projectId: PROJECT },
      ]);
      expect(added.connector).toBe("added-label");
    }).pipe(
      Effect.provide(
        Layer.merge(runtime.layer, discoverWith({ installedConnectorId: personal.connectorId })),
      ),
    );
  });

  it.effect("still reports a service already added when no label asks for another", () => {
    const runtime = runtimeWith([personal]);
    return Effect.gen(function* () {
      const added = yield* addConnector({ from: "com.example/gmail", location });
      expect(added.message).toContain("already added");
      expect(runtime.adds).toEqual([]);
    }).pipe(
      Effect.provide(
        Layer.merge(runtime.layer, discoverWith({ installedConnectorId: personal.connectorId })),
      ),
    );
  });

  it.effect("doesn't call a service ready here when it reaches other projects only", () => {
    const elsewhere = hosted("gmail", {
      availability: { type: "projects", projectIds: [OTHER_PROJECT] },
    });
    const runtime = runtimeWith([elsewhere]);
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(
        addConnector({ from: "com.example/gmail", location, projectId: PROJECT }),
      );
      expect(refused.reason).toBe("invalid-input");
      // Its server name, so the agent can say which connection it means.
      expect(refused.message).toContain("gmail");
      expect(runtime.adds).toEqual([]);
    }).pipe(
      Effect.provide(
        Layer.merge(runtime.layer, discoverWith({ installedConnectorId: elsewhere.connectorId })),
      ),
    );
  });

  it.effect("refuses a label for a connector that runs on this computer", () => {
    const runtime = runtimeWith([]);
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(
        addConnector({ from: "/tmp/tool.mcpb", location, accountLabel: "Work" }),
      );
      expect(refused.reason).toBe("invalid-input");
      expect(runtime.adds).toEqual([]);
    }).pipe(Effect.provide(runtime.layer));
  });
});

describe("the agent's list of connectors", () => {
  it.effect("names each account and says whether it reaches this chat's project", () => {
    const withheld = hosted("gmail", { withheldIn: [PROJECT] });
    const projectOnly = hosted("gmail-work", {
      accountLabel: "Work",
      availability: { type: "projects", projectIds: [PROJECT] },
    });
    const runtime = runtimeWith([withheld, projectOnly]);
    return Effect.gen(function* () {
      const listed = yield* listConnectors({ providerInstanceId: CLAUDE, projectId: PROJECT });
      expect(listed.connectors).toMatchObject([
        { connector: "gmail", name: "Gmail", scope: "all-projects", here: false },
        { connector: "gmail-work", account: "Work", scope: "projects", here: true },
      ]);
      expect(listed.connectors[0]).not.toHaveProperty("account");
    }).pipe(Effect.provide(runtime.layer));
  });
});
