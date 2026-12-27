import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource } from "gt-react";
import { describe, expect, it } from "vitest";

import { ACCOUNT_SERVICES, accountServiceRoutes as routesWith } from "./accountServices";
import { routeListing, servedRouteIds, storeInstallKey } from "./serviceAgentActions";

const accountServiceRoutes = (
  service: Parameters<typeof routesWith>[0],
  providers: Parameters<typeof routesWith>[1],
  inventoryRead: Parameters<typeof routesWith>[2] = () => true,
) => routesWith(service, providers, inventoryRead, mSource);

const telegram = ACCOUNT_SERVICES.find((service) => service.id === "telegram")!;
const imessage = ACCOUNT_SERVICES.find((service) => service.id === "imessage")!;

const provider = (
  driver: string,
  instanceId: string,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-13T00:00:00.000Z",
  version: null,
  models: [],
  slashCommands: [],
  skills: [],
  plugins: [],
  ...overrides,
});

const claude = (id: string, home: string | undefined) =>
  provider("claudeAgent", id, home ? { pluginHomes: { claude: home } } : {});
const scientAgent = (home: string | undefined, overrides: Partial<ServerProvider> = {}) =>
  provider("scient", "scient", {
    version: "0.1.3",
    usesClaudePlugins: true,
    ...(home ? { pluginHomes: { claude: home } } : {}),
    ...overrides,
  });

const served = (
  providers: ReadonlyArray<ServerProvider>,
  primary?: ServerProvider,
  service = imessage,
) =>
  [
    ...servedRouteIds(
      accountServiceRoutes(service, providers),
      providers,
      primary
        ? storeInstallKey(primary, { kind: "shared", id: service.stores!.claude! }, providers)
        : undefined,
    ),
  ].toSorted();

describe("servedRouteIds", () => {
  const shared = [claude("claude", "/h/claude"), scientAgent("/h/claude")];

  it("gives each agent its own Connect when the page has none", () => {
    expect(served(shared)).toEqual([]);
  });

  it("serves every row of the page's own copy", () => {
    expect(served(shared, shared[0])).toEqual(["claude", "scient"]);
    // Sharing a plugin home does not give Scient Agent Claude Code channels.
    expect(served(shared, shared[0], telegram)).toEqual(["claude"]);
  });

  it("keeps the Scient Agent's Connect when its home is another or unknown", () => {
    for (const home of ["/h/other", undefined]) {
      const providers = [claude("claude", "/h/claude"), scientAgent(home)];
      expect(served(providers, providers[0])).toEqual(["claude"]);
    }
  });

  it("keeps a row whose Add goes into another instance than the page's", () => {
    const providers = [claude("work", "/h/work"), claude("personal", "/h/personal")];
    expect(served(providers, providers[0])).toEqual(["work"]);
  });
});

describe("routeListing", () => {
  const codex = (id: string) =>
    provider("codex", id, { auth: { status: "authenticated", type: "chatgpt" } });
  const entry = (marketplace: string, disabledReason?: string) => ({
    id: `kit@${marketplace}`,
    name: "kit",
    marketplace,
    displayName: "Kit",
    description: "",
    kind: "codex" as const,
    installed: false,
    includes: [],
    apps: [],
    ...(disabledReason ? { disabledReason } : {}),
  });
  const agents = [codex("home"), codex("work")];
  const inWork = (marketplace: string, own?: ReturnType<typeof entry>) => {
    const listed = entry(marketplace);
    const service = { ...telegram, stores: { codex: listed.id } };
    return routeListing(accountServiceRoutes(service, agents)[1]!, agents, {
      sources: { codex: { instanceId: "home", entry: listed } },
      byAgent: new Map(own ? [["work", own]] : []),
    });
  };

  it("never offers one Codex home's own marketplace to another", () => {
    expect(inWork("lab")).toBe("other-store");
    expect(inWork("openai-curated-remote")).toMatchObject({ sourceInstanceId: "home" });
  });

  it("keeps what the agent's own store says about the listing", () => {
    const own = entry("openai-curated-remote", "Requires pro");
    expect(inWork("openai-curated-remote", own)).toMatchObject({ entry: own });
  });
});
