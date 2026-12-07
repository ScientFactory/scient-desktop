// @effect-diagnostics nodeBuiltinImport:off -- Synchronous random ids for proxy-owned session handles.
/**
 * Proxy-owned MCP session ids. An agent never sees a vendor `mcp-session-id`;
 * it receives an opaque id bound to the connector and to the Scient provider
 * session that opened it, so one session's upstream id cannot be replayed by
 * another session that shares the same vendor credential.
 */
import * as NodeCrypto from "node:crypto";

import type { ConnectorForwardRequest } from "../ExtensionsServices.ts";

const MAX_BINDINGS = 4096;

/** Where a session to a local program was opened; it answers nowhere else. */
interface OpenedAt {
  readonly location: ConnectorForwardRequest["location"];
}

type SessionBinding =
  | {
      readonly kind: "upstream";
      readonly connectorId: string;
      readonly providerSessionId: string;
      readonly upstreamSessionId: string;
      catalogLoaded: boolean;
      openedAt: OpenedAt | undefined;
    }
  | {
      readonly kind: "synthetic";
      readonly connectorId: string;
      readonly providerSessionId: string;
      readonly reason: string;
    };

export type ResolvedSessionBinding =
  | {
      readonly kind: "upstream";
      readonly upstreamSessionId: string;
      readonly catalogLoaded: boolean;
      readonly openedAt: OpenedAt | undefined;
    }
  | {
      readonly kind: "synthetic";
      readonly reason: string;
    };

const ownerKey = (binding: {
  readonly connectorId: string;
  readonly providerSessionId: string;
  readonly upstreamSessionId: string;
}) => `${binding.connectorId}\u0000${binding.providerSessionId}\u0000${binding.upstreamSessionId}`;

export class ConnectorSessionBindings {
  /** Insertion order is eviction order. */
  private readonly byProxyId = new Map<string, SessionBinding>();
  private readonly byOwner = new Map<string, string>();

  /** The upstream id for `proxySessionId`, only for the caller that owns it. */
  resolve(
    proxySessionId: string,
    connectorId: string,
    providerSessionId: string,
  ): string | undefined {
    const binding = this.byProxyId.get(proxySessionId);
    return binding !== undefined &&
      binding.kind === "upstream" &&
      binding.connectorId === connectorId &&
      binding.providerSessionId === providerSessionId
      ? binding.upstreamSessionId
      : undefined;
  }

  /** Full proxy session state (upstream or synthetic empty session) for the owning caller. */
  resolveBinding(
    proxySessionId: string,
    connectorId: string,
    providerSessionId: string,
  ): ResolvedSessionBinding | undefined {
    const binding = this.byProxyId.get(proxySessionId);
    if (
      binding === undefined ||
      binding.connectorId !== connectorId ||
      binding.providerSessionId !== providerSessionId
    ) {
      return undefined;
    }
    return binding.kind === "upstream"
      ? {
          kind: "upstream",
          upstreamSessionId: binding.upstreamSessionId,
          catalogLoaded: binding.catalogLoaded,
          openedAt: binding.openedAt,
        }
      : { kind: "synthetic", reason: binding.reason };
  }

  /**
   * The proxy id the caller sees for an upstream session the vendor issued to it. `openedAt`
   * lives and dies with the binding, so a binding that had a place is never unfenced.
   */
  bind(
    connectorId: string,
    providerSessionId: string,
    upstreamSessionId: string,
    openedAt?: OpenedAt,
  ): string {
    const binding: SessionBinding = {
      kind: "upstream",
      connectorId,
      providerSessionId,
      upstreamSessionId,
      catalogLoaded: false,
      openedAt,
    };
    const key = ownerKey(binding);
    const existing = this.byOwner.get(key);
    if (existing !== undefined) {
      const kept = this.byProxyId.get(existing);
      if (kept?.kind === "upstream" && openedAt !== undefined) kept.openedAt = openedAt;
      return existing;
    }
    const proxySessionId = `scs_${NodeCrypto.randomBytes(24).toString("base64url")}`;
    this.byProxyId.set(proxySessionId, binding);
    this.byOwner.set(key, proxySessionId);
    this.evictOverflow();
    return proxySessionId;
  }

  /** Issues a synthetic proxy session backed by no upstream session (timed-out or cooling-down initialize). */
  bindSynthetic(connectorId: string, providerSessionId: string, reason: string): string {
    const proxySessionId = `scs_${NodeCrypto.randomBytes(24).toString("base64url")}`;
    this.byProxyId.set(proxySessionId, {
      kind: "synthetic",
      connectorId,
      providerSessionId,
      reason,
    });
    this.evictOverflow();
    return proxySessionId;
  }

  /** Replaces an existing upstream binding in place with a synthetic empty session. */
  replaceWithSynthetic(proxySessionId: string, reason: string): boolean {
    const binding = this.byProxyId.get(proxySessionId);
    if (binding === undefined) return false;
    if (binding.kind === "upstream") {
      this.byOwner.delete(ownerKey(binding));
    }
    this.byProxyId.set(proxySessionId, {
      kind: "synthetic",
      connectorId: binding.connectorId,
      providerSessionId: binding.providerSessionId,
      reason,
    });
    return true;
  }

  /** Records that this upstream session has completed at least one genuine tools/list catalog load. */
  markCatalogLoaded(proxySessionId: string): void {
    const binding = this.byProxyId.get(proxySessionId);
    if (binding !== undefined && binding.kind === "upstream") {
      binding.catalogLoaded = true;
    }
  }

  private evictOverflow(): void {
    for (const [oldest] of this.byProxyId) {
      if (this.byProxyId.size <= MAX_BINDINGS) break;
      this.drop(oldest);
    }
  }

  drop(proxySessionId: string): void {
    const binding = this.byProxyId.get(proxySessionId);
    if (binding === undefined) return;
    this.byProxyId.delete(proxySessionId);
    if (binding.kind === "upstream") {
      this.byOwner.delete(ownerKey(binding));
    }
  }

  dropConnector(connectorId: string): void {
    for (const [proxySessionId, binding] of this.byProxyId) {
      if (binding.connectorId === connectorId) this.drop(proxySessionId);
    }
  }
}
