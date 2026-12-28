// oxlint-disable effecttsgo/node-builtin-import -- Hashes identities so a URL's query never travels with them.
/**
 * Offline identities of MCP connections. Equal identities reach the same endpoint as the same
 * account, so a session needs only one of them. `undefined` means equivalence can't be proven
 * offline, and both connections are kept.
 */
import * as NodeCrypto from "node:crypto";

import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";

import type { ConnectorRecord } from "./connectors/ConnectorStateStore.ts";

/** Room for a `_2` suffix within the 48 characters a server name may have. */
const MAX_SERVER_NAME_BASE = 44;

/** The server name a connector gets for a display name, before a suffix makes it unique. */
export const connectorServerNameBase = (displayName: string): string =>
  displayName
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+/, "")
    .slice(0, MAX_SERVER_NAME_BASE)
    .replace(/[-_]+$/, "") || "connector";

/** Path and query stay exact: they can select a different service or tenant. */
const identityOf = (rawUrl: string, account: string): string | undefined => {
  const url = URL.parse(rawUrl);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  // `host` is already lowercase and omits the scheme's default port.
  const endpoint = `${url.protocol}//${url.host}${url.pathname}${url.search}`;
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([endpoint, account]))
    .digest("hex");
};

/** Headers or OAuth on a settings server name an account Scient can't compare. */
export const settingsServerIdentity = (server: ResolvedMcpServer): string | undefined =>
  server.transport.type === "http" &&
  server.transport.headers.length === 0 &&
  server.transport.oauth === undefined
    ? identityOf(server.transport.url, "none")
    : undefined;

/** OAuth connectors each hold their own sign-in; local connectors have no URL. */
export const connectorRecordIdentity = (record: ConnectorRecord): string | undefined => {
  // Extra headers can name another account at the same address.
  if (record.headers !== undefined) return undefined;
  const auth = record.auth;
  switch (auth.type) {
    case "none":
      return identityOf(
        record.url,
        // Fixed headers may name an account, so only the same ones prove the same service.
        record.fixedHeaders === undefined
          ? "none"
          : `headers:${JSON.stringify(Object.entries(record.fixedHeaders).sort())}`,
      );
    case "credential":
      return identityOf(
        record.url,
        `credential:${auth.strategy}:${auth.headerName?.toLowerCase() ?? ""}:${auth.accountRef ?? auth.credentialRef}`,
      );
    case "source-control":
      return identityOf(record.url, `source-control:${auth.host}:${auth.account}`);
    case "oauth":
      return undefined;
  }
};
