// @effect-diagnostics nodeBuiltinImport:off -- Pure offline SHA-256 hashing of non-secret connection identities.
import * as NodeCrypto from "node:crypto";

import type { ProviderDriverKind, ResolvedMcpServer } from "@t3tools/contracts";

import type { ConnectorRecord } from "./connectors/ConnectorStateStore.ts";

const sha256 = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

/**
 * Normalize an HTTP(S) MCP endpoint for connection-equivalence checks.
 * Lowercases scheme/host, drops default ports (:80 / :443), preserves the pathname
 * (including trailing slashes) and query string verbatim, and rejects URLs with
 * embedded userinfo.
 */
export function normalizeHttpEndpoint(rawUrl: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return undefined;
  }
  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== "http:" && scheme !== "https:") return undefined;
  if (parsed.username !== "" || parsed.password !== "") return undefined;
  const host = parsed.hostname.toLowerCase();
  const port =
    (scheme === "https:" && parsed.port === "443") || (scheme === "http:" && parsed.port === "80")
      ? ""
      : parsed.port;
  return `${scheme}//${host}${port ? `:${port}` : ""}${parsed.pathname}${parsed.search}`;
}

const normalizeCwd = (cwd: string | null | undefined): string =>
  cwd === undefined || cwd === null ? "" : cwd.trim().replaceAll("\\", "/").replace(/\/+$/u, "");

const ACP_DRIVERS = new Set<string>(["acpRegistry", "antigravity", "droid", "fx", "grok", "kiro"]);
const FULL_SETTINGS_MCP_DRIVERS = new Set<string>(["claudeAgent", "codex", "cursor", "opencode"]);

export function isAcpDriver(driver: ProviderDriverKind): boolean {
  return ACP_DRIVERS.has(driver);
}

/**
 * Filter settings MCP servers to only those the target driver can actually consume.
 * A settings server a provider cannot use (e.g. HTTP on a stdio-only ACP agent, or any
 * Scient-injected settings server on Scient Agent / Pi / Muse) must never suppress a connector.
 */
export function settingsMcpServersSupportedByDriver(
  driver: ProviderDriverKind,
  servers: ReadonlyArray<ResolvedMcpServer>,
  options?: { readonly acpSupportsHttp?: boolean },
): ReadonlyArray<ResolvedMcpServer> {
  if (FULL_SETTINGS_MCP_DRIVERS.has(driver)) return servers;
  if (ACP_DRIVERS.has(driver)) {
    return options?.acpSupportsHttp === true
      ? servers
      : servers.filter((server) => server.transport.type === "stdio");
  }
  return [];
}

/**
 * Pure offline connection identity for a settings MCP server.
 * Never returns raw secrets (values are hashed into the opaque digest) and never infers
 * equivalence by stripping Windows/POSIX launcher differences (e.g. `npx.cmd` vs `npx`).
 */
export function connectionIdentityForSettingsServer(
  server: ResolvedMcpServer,
  cwd?: string | null,
): string | undefined {
  if (server.transport.type === "http") {
    const endpoint = normalizeHttpEndpoint(server.transport.url);
    if (endpoint === undefined) return undefined;
    const sortedHeaders = server.transport.headers
      .map((header) => [header.name.trim().toLowerCase(), header.value] as const)
      .toSorted(
        (left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]),
      );
    const authTag =
      server.transport.oauth !== undefined
        ? `oauth:${server.transport.oauth.clientId}:${sha256(server.transport.oauth.clientSecret?.value ?? "")}`
        : sortedHeaders.length === 0
          ? "none"
          : `headers:${sha256(JSON.stringify(sortedHeaders))}`;
    return `http:${sha256(JSON.stringify([endpoint, authTag]))}`;
  }
  const command = server.transport.command.trim();
  if (command === "") return undefined;
  const sortedEnv = server.transport.env
    .map((entry) => [entry.name.trim(), entry.value] as const)
    .toSorted((left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]));
  const envTag = sortedEnv.length === 0 ? "none" : `env:${sha256(JSON.stringify(sortedEnv))}`;
  return `stdio:${sha256(
    JSON.stringify([command, [...server.transport.args], normalizeCwd(cwd), envTag]),
  )}`;
}

/** Pure offline connection identity for a Scient connector record (never contains raw secrets). */
export function connectionIdentityForConnectorRecord(record: ConnectorRecord): string | undefined {
  if (record.local !== undefined) {
    const sortedSettings = Object.entries(record.local.settings).toSorted(([a], [b]) =>
      a.localeCompare(b),
    );
    const sortedKeys = Object.entries(record.local.keys).toSorted(([a], [b]) => a.localeCompare(b));
    return `local:${sha256(
      JSON.stringify([
        record.local.kind,
        record.local.directory,
        sortedSettings,
        sortedKeys,
        record.local.signIn ?? null,
      ]),
    )}`;
  }
  const endpoint = normalizeHttpEndpoint(record.url);
  if (endpoint === undefined) return undefined;
  const authTag = (() => {
    switch (record.auth.type) {
      case "none":
        return "none";
      case "credential":
        return `credential:${record.auth.strategy}:${(record.auth.headerName ?? "").trim().toLowerCase()}:${record.auth.accountRef ?? record.auth.credentialRef}`;
      case "source-control":
        return `source-control:${record.auth.host.trim().toLowerCase()}:${record.auth.account.trim().toLowerCase()}`;
      case "oauth":
        return `oauth:${record.auth.credentialRef ?? record.connectorId}:${record.auth.issuer ?? ""}:${(record.auth.scopes ?? []).toSorted().join(",")}`;
    }
  })();
  return `http:${sha256(JSON.stringify([endpoint, authTag]))}`;
}

/**
 * Pure offline connection identity for a plugin-key HTTP connector delivery.
 * Hashes normalized URL, canonical header-name/template entries (never resolved secrets),
 * and referenced env-name → account-ref bindings (plus whole-plugin binding identity when given).
 */
export function connectionIdentityForPluginKeyHttp(input: {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly referencedBindings: ReadonlyArray<readonly [envName: string, accountRef: string]>;
  readonly bindingIdentity?: string;
}): string | undefined {
  const endpoint = normalizeHttpEndpoint(input.url);
  if (endpoint === undefined) return undefined;
  const sortedHeaders = Object.entries(input.headers)
    .map(([name, template]) => [name.trim().toLowerCase(), template] as const)
    .toSorted((left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]));
  const sortedBindings = [...input.referencedBindings].toSorted(
    (left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]),
  );
  return `http:${sha256(
    JSON.stringify([
      endpoint,
      "plugin-key",
      input.bindingIdentity ?? "",
      sortedBindings,
      sortedHeaders,
    ]),
  )}`;
}
