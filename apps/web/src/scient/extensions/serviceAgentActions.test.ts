import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource } from "gt-react";
import { describe, expect, it } from "vitest";

import { ACCOUNT_SERVICES, accountServiceRoutes as routesWith } from "./accountServices";
import { servedRouteIds, storeInstallKey } from "./serviceAgentActions";

const accountServiceRoutes = (
  service: Parameters<typeof routesWith>[0],
  providers: Parameters<typeof routesWith>[1],
  inventoryRead: Parameters<typeof routesWith>[2] = () => true,
) => routesWith(service, providers, inventoryRead, mSource);

const telegram = ACCOUNT_SERVICES.find((service) => service.id === "telegram")!;
const TELEGRAM = telegram.stores!.claude!;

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

const served = (providers: ReadonlyArray<ServerProvider>, primary?: ServerProvider) =>
  [
    ...servedRouteIds(
      accountServiceRoutes(telegram, providers),
      providers,
      primary ? storeInstallKey(primary, { kind: "shared", id: TELEGRAM }, providers) : undefined,
    ),
  ].toSorted();

describe("servedRouteIds", () => {
  it("leaves one Add for Claude and the Scient Agent reading its home", () => {
    expect(served([claude("claude", "/h/claude"), scientAgent("/h/claude")])).toEqual(["scient"]);
  });

  it("keeps each Add when the Scient Agent reads another home", () => {
    expect(served([claude("claude", "/h/claude"), scientAgent("/h/other")])).toEqual([]);
  });

  it("keeps the Scient Agent's Add when its home is unknown", () => {
    expect(served([claude("claude", "/h/claude"), scientAgent(undefined)])).toEqual([]);
  });

  it("keeps each Add for different packages", () => {
    const providers = [claude("claude", "/h/claude"), scientAgent("/h/claude")];
    const routes = accountServiceRoutes(telegram, providers).map((route) =>
      route.driver === "scient" && !("page" in route)
        ? { ...route, entry: { kind: "shared" as const, id: "telegram@other-marketplace" } }
        : route,
    );
    expect([...servedRouteIds(routes, providers)]).toEqual([]);
  });

  it("keeps a row whose Add goes into another instance than the page's", () => {
    const providers = [claude("work", "/h/work"), claude("personal", "/h/personal")];
    expect(served(providers, providers[0])).toEqual(["work"]);
  });
});
