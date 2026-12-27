/**
 * Public https, plus the exact typed origin within the class pinned when it was added; every socket
 * lookup rechecks it (no rebinding) and special-use ranges are never reached. A typed loopback host
 * may reach its other ports only during its own sign-in. Only unauthenticated GET/HEAD follow redirects;
 * a hosted exchange follows same-origin 307/308 only, and reports any other same-origin move typed.
 */
import * as NodeDns from "node:dns";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";

import * as Schema from "effect/Schema";
import type * as Undici from "undici";

import {
  CONNECTOR_STREAM_LEASE_MS,
  isConnectorExchangeTimeout,
} from "./ConnectorExchangeDeadline.ts";

export const CONNECTOR_MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const CONNECTOR_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
/** Each exchange runs on its own clocks (`ConnectorExchangeDeadline`); this is a backstop. */
const CONNECTOR_PROXY_BACKSTOP_MS = CONNECTOR_STREAM_LEASE_MS + 60_000;
/** Probe, discovery, token and revocation requests. */
export const CONNECTOR_CONTROL_TIMEOUT_MS = 30_000;
export const CONNECTOR_CONTROL_MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;

/** Request headers a redirect may carry: nothing that identifies or authenticates the caller. */
const REDIRECTABLE_HEADERS: Readonly<Record<string, true>> = {
  accept: true,
  "accept-language": true,
  "mcp-protocol-version": true,
  "user-agent": true,
};

export type ConnectorFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * Where a typed connector address pointed when it was added. `loopback` is loopback syntax
 * (`localhost` or a loopback literal); `private` is a private literal, or a name whose every
 * answer was private or loopback; anything else is `public` and stays strict.
 */
export type ConnectorAddressClass = "public" | "private" | "loopback";

export interface ConnectorEgressPolicy {
  /** The typed origin that may use plain http and non-public addresses of its class. */
  readonly typed?: {
    readonly origin: string;
    readonly addressClass: "private" | "loopback";
    /** A classified loopback record may reach its host's other ports while signing in. */
    readonly signInPortsEligible: boolean;
    /** Set only on the policy of that connector's own OAuth flow. */
    readonly otherLoopbackPorts: boolean;
  };
}

export const STRICT_EGRESS_POLICY: ConnectorEgressPolicy = {};

export class ConnectorEgressRejected extends Schema.TaggedError<ConnectorEgressRejected>()(
  "ConnectorEgressRejected",
  {
    reason: Schema.Literals(["blocked-url", "blocked-address", "redirect", "response-too-large"]),
    message: Schema.String,
  },
) {}

export const isConnectorEgressRejected = Schema.is(ConnectorEgressRejected);

/** The server moved to `url`, on the same origin: origin and path only, safe to show and save. */
export class ConnectorMoved extends Schema.TaggedError<ConnectorMoved>()("ConnectorMoved", {
  url: Schema.String,
  message: Schema.String,
}) {}

export const isConnectorMoved = Schema.is(ConnectorMoved);

/** A new path on the same origin, with the request's own query and no fragment or user info. */
const isSameOriginMove = (next: URL, from: URL) =>
  next.origin === from.origin &&
  next.username === "" &&
  next.password === "" &&
  next.hash === "" &&
  next.search === from.search &&
  next.pathname !== from.pathname;

const movedTo = (target: URL): ConnectorMoved => {
  const url = `${target.origin}${target.pathname}`;
  return new ConnectorMoved({ url, message: `The connector moved to ${url}.` });
};

// undici stays external to the CLI bundle; only `require` loads it from disk
// inside a single executable (see outboundHttp.ts).
const requireUndici = NodeModule.createRequire(import.meta.url);
let undiciModule: typeof Undici | undefined;
const undici = (): typeof Undici => (undiciModule ??= requireUndici("undici") as typeof Undici);

/** IPv4 ranges that are not globally routable unicast (RFC 6890 and successors). */
const NON_PUBLIC_IPV4 = (() => {
  const list = new NodeNet.BlockList();
  for (const [network, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ] as const) {
    list.addSubnet(network, prefix, "ipv4");
  }
  return list;
})();

/** RFC 1918 and CGNAT/Tailscale: the IPv4 addresses a typed private origin may use. */
const PRIVATE_IPV4 = (() => {
  const list = new NodeNet.BlockList();
  for (const network of ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"]) {
    const [address, prefix] = network.split("/") as [string, string];
    list.addSubnet(address, Number(prefix), "ipv4");
  }
  return list;
})();

const isPublicIpv4 = (address: string) =>
  NodeNet.isIPv4(address) && !NON_PUBLIC_IPV4.check(address, "ipv4");

/** Eight 16-bit groups of a valid IPv6 address (zone id and embedded IPv4 handled). */
const ipv6Groups = (address: string): ReadonlyArray<number> => {
  let text = address.toLowerCase().split("%")[0]!;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", tail] = text.split("::");
  const headGroups = head === "" ? [] : head.split(":");
  const tailGroups = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups =
    tail === undefined
      ? headGroups
      : [
          ...headGroups,
          ...Array.from({ length: 8 - headGroups.length - tailGroups.length }, () => "0"),
          ...tailGroups,
        ];
  return groups.map((group) => Number.parseInt(group, 16));
};

const ipv4FromGroups = (high: number, low: number) =>
  `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;

/** The IPv4 address an IPv4-mapped IPv6 address carries, if it is one. */
const mappedIpv4 = (g: ReadonlyArray<number>): string | undefined =>
  g.length === 8 && g.slice(0, 5).every((group) => group === 0) && g[5] === 0xffff
    ? ipv4FromGroups(g[6]!, g[7]!)
    : undefined;

/**
 * Only global IPv6 unicast outside special ranges is public. Judge mapped/6to4 by embedded IPv4;
 * reject NAT64, compatible/local, Teredo, documentation, and benchmark ranges.
 */
const isPublicIpv6 = (address: string): boolean => {
  const g = ipv6Groups(address);
  if (g.length !== 8 || g.some((group) => Number.isNaN(group))) return false;
  const mapped = mappedIpv4(g);
  if (mapped !== undefined) return isPublicIpv4(mapped);
  if ((g[0]! & 0xe000) !== 0x2000) return false;
  // 2001::/23 IETF protocol assignments (Teredo 2001::/32, benchmarking, ORCHID, …).
  if (g[0] === 0x2001 && g[1]! < 0x0200) return false;
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false;
  if (g[0] === 0x3fff && g[1]! < 0x1000) return false;
  if (g[0] === 0x2002) return isPublicIpv4(ipv4FromGroups(g[1]!, g[2]!));
  return true;
};

export const isPublicAddress = (address: string): boolean => {
  switch (NodeNet.isIP(address)) {
    case 4:
      return isPublicIpv4(address);
    case 6:
      return isPublicIpv6(address);
    default:
      return false;
  }
};

/**
 * What an IP address is to connector egress. `special` covers link-local, cloud metadata,
 * documentation, benchmark, multicast, unspecified, broadcast and translation ranges: never
 * reachable, typed or not.
 */
export type ConnectorAddressKind = "public" | "private" | "loopback" | "special";

const classifyIpv4 = (address: string): ConnectorAddressKind => {
  if (address.startsWith("127.") && NodeNet.isIPv4(address)) return "loopback";
  if (PRIVATE_IPV4.check(address, "ipv4")) return "private";
  return isPublicIpv4(address) ? "public" : "special";
};

const classifyAddress = (address: string): ConnectorAddressKind => {
  const family = NodeNet.isIP(address);
  if (family === 4) return classifyIpv4(address);
  if (family !== 6) return "special";
  const g = ipv6Groups(address);
  if (g.length !== 8 || g.some((group) => Number.isNaN(group))) return "special";
  const mapped = mappedIpv4(g);
  if (mapped !== undefined) return classifyIpv4(mapped);
  if (g.slice(0, 7).every((group) => group === 0) && g[7] === 1) return "loopback";
  // fd00:ec2::254, the EC2 instance metadata service, sits inside the ULA range.
  if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g.slice(2, 7).every((x) => x === 0) && g[7] === 0x254)
    return "special";
  if ((g[0]! & 0xfe00) === 0xfc00) return "private";
  return isPublicIpv6(address) ? "public" : "special";
};

const bareHostname = (hostname: string) =>
  (hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname
  ).toLowerCase();

const isLoopbackSyntax = (host: string): boolean =>
  host === "localhost" || (NodeNet.isIP(host) !== 0 && classifyAddress(host) === "loopback");

/**
 * The policy for a connector address. Only a URL typed by the user or an agent (`url` source)
 * earns an exception, for that exact origin and the class pinned when it was added. A record
 * from before classes were stored keeps the old exact-origin exception for loopback syntax only.
 * An address an installed plugin's package names counts as typed: installing it is as deliberate.
 */
export const egressPolicyFor = (
  url: string,
  source: { readonly type: string },
  addressClass?: ConnectorAddressClass,
): ConnectorEgressPolicy => {
  const typed = source.type === "url" || (source.type === "plugin" && addressClass !== undefined);
  if (!typed || !URL.canParse(url)) return STRICT_EGRESS_POLICY;
  const parsed = new URL(url);
  const host = bareHostname(parsed.hostname);
  const typedClass =
    addressClass ?? (isLoopbackSyntax(host) ? ("loopback" as const) : ("public" as const));
  if (typedClass === "public") return STRICT_EGRESS_POLICY;
  if (typedClass === "loopback" && !isLoopbackSyntax(host)) return STRICT_EGRESS_POLICY;
  return {
    typed: {
      origin: parsed.origin,
      addressClass: typedClass,
      signInPortsEligible: addressClass === "loopback",
      otherLoopbackPorts: false,
    },
  };
};

/** The policy for one connector's OAuth flow: a classified loopback host's other ports too. */
export const signInEgressPolicy = (policy: ConnectorEgressPolicy): ConnectorEgressPolicy =>
  policy.typed?.signInPortsEligible === true
    ? { typed: { ...policy.typed, otherLoopbackPorts: true } }
    : policy;

const blockedAddress = () =>
  new ConnectorEgressRejected({
    reason: "blocked-address",
    message:
      "Connectors cannot reach private or loopback addresses that were not typed as the connector's own address.",
  });

const specialUseAddress = () =>
  new ConnectorEgressRejected({
    reason: "blocked-address",
    message:
      "Connectors cannot reach link-local or cloud metadata addresses, or other special-use addresses.",
  });

/** The typed origin, or with the sign-in exception the same loopback host on another port. */
const admits = (url: URL, policy: ConnectorEgressPolicy): boolean => {
  const typed = policy.typed;
  if (typed === undefined) return false;
  if (url.origin === typed.origin) return true;
  if (!typed.otherLoopbackPorts || typed.addressClass !== "loopback") return false;
  const origin = new URL(typed.origin);
  return (
    url.protocol === origin.protocol && bareHostname(url.hostname) === bareHostname(origin.hostname)
  );
};

/** Validates a connector-reachable URL. Returns the parsed URL without its fragment. */
export const checkConnectorUrl = (
  raw: string | URL,
  policy: ConnectorEgressPolicy,
): URL | ConnectorEgressRejected => {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    return new ConnectorEgressRejected({
      reason: "blocked-url",
      message: "The address is not a valid URL.",
    });
  }
  if (url.username !== "" || url.password !== "") {
    return new ConnectorEgressRejected({
      reason: "blocked-url",
      message: "Connector addresses cannot contain a user name or password.",
    });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return new ConnectorEgressRejected({
      reason: "blocked-url",
      message: "Connectors must use https.",
    });
  }
  const host = bareHostname(url.hostname);
  const literal = NodeNet.isIP(host) !== 0 ? classifyAddress(host) : undefined;
  if (literal === "special") return specialUseAddress();
  if (!admits(url, policy)) {
    if (url.protocol === "http:") {
      return new ConnectorEgressRejected({
        reason: "blocked-url",
        message:
          "Connectors must use https. Plain http is allowed only for the local or private address you typed.",
      });
    }
    if (host === "localhost" || (literal !== undefined && literal !== "public")) {
      return blockedAddress();
    }
  }
  url.hash = "";
  return url;
};

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | ReadonlyArray<NodeDns.LookupAddress>,
  family?: number,
) => void;

/** `dns.lookup` with every answer; injectable so tests can give synthetic answers. */
export type ConnectorResolver = (
  hostname: string,
  options: NodeDns.LookupOptions,
) => Promise<ReadonlyArray<NodeDns.LookupAddress>>;

const systemResolver: ConnectorResolver = (hostname, options) =>
  new Promise((resolve, reject) =>
    NodeDns.lookup(hostname, { ...options, all: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses),
    ),
  );

/**
 * The class a typed address gets when it is added, on the server before the first probe:
 * loopback syntax, a literal's own class, or for a name `private` only when every answer is
 * private or loopback. A name that does not resolve is `public`, so it stays strict.
 */
export const classifyTypedAddress = async (
  url: string,
  resolver: ConnectorResolver = systemResolver,
): Promise<ConnectorAddressClass | ConnectorEgressRejected> => {
  // An unparsable address is refused by `checkConnectorUrl` afterwards.
  if (!URL.canParse(url)) return "public";
  const host = bareHostname(new URL(url).hostname);
  if (host === "localhost") return "loopback";
  if (NodeNet.isIP(host) !== 0) {
    const kind = classifyAddress(host);
    return kind === "special" ? specialUseAddress() : kind;
  }
  const answers = await resolver(host, {}).catch(() => []);
  return answers.length > 0 &&
    answers.every((entry) => {
      const kind = classifyAddress(entry.address);
      return kind === "private" || kind === "loopback";
    })
    ? "private"
    : "public";
};

/**
 * Resolves like `dns.lookup`, then refuses the connection unless every answer fits: public for
 * strict connections, and for an admitted typed host the class pinned when it was added.
 * Empty answers and special-use addresses are always refused.
 */
const makeGuardedLookup =
  (resolver: ConnectorResolver, admitted: ConnectorEgressPolicy["typed"]) =>
  (hostname: string, options: NodeDns.LookupOptions, callback: LookupCallback): void => {
    const typedHost =
      admitted !== undefined &&
      bareHostname(new URL(admitted.origin).hostname) === bareHostname(hostname);
    const allowed = (address: string) => {
      const kind = classifyAddress(address);
      if (!typedHost) return kind === "public";
      return kind === "loopback" || (kind === "private" && admitted.addressClass === "private");
    };
    resolver(hostname, options).then(
      (addresses) => {
        if (addresses.length === 0 || !addresses.every((entry) => allowed(entry.address))) {
          const blocked: NodeJS.ErrnoException = new ConnectorEgressRejected({
            reason: "blocked-address",
            message: `Connectors cannot reach ${hostname}: it resolves to an address this connector may not use.`,
          });
          blocked.code = "ECONNREFUSED";
          callback(blocked, []);
          return;
        }
        if (options.all === true) {
          callback(null, addresses);
          return;
        }
        const [first] = addresses;
        callback(null, first!.address, first!.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, []),
    );
  };

const agents = new WeakMap<ConnectorResolver, Map<string, Undici.Agent>>();
/** One dispatcher per admitted origin and class, and one strict dispatcher for the rest. */
const agentFor = (
  policy: ConnectorEgressPolicy,
  target: URL,
  resolver: ConnectorResolver,
): Undici.Agent => {
  const admitted = admits(target, policy) ? policy.typed : undefined;
  const key = admitted === undefined ? "" : `${admitted.addressClass}|${target.origin}`;
  let byKey = agents.get(resolver);
  if (byKey === undefined) {
    byKey = new Map();
    agents.set(resolver, byKey);
  }
  const existing = byKey.get(key);
  if (existing) return existing;
  const agent = new (undici().Agent)({
    allowH2: false,
    connect: { lookup: makeGuardedLookup(resolver, admitted) as never },
  });
  byKey.set(key, agent);
  return agent;
};

const NULL_BODY_STATUSES: Readonly<Record<number, true>> = {
  101: true,
  204: true,
  205: true,
  304: true,
};

const limitBody = (
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): ReadableStream<Uint8Array> => {
  let total = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          controller.error(
            new ConnectorEgressRejected({
              reason: "response-too-large",
              message: "The connector response exceeded the size limit.",
            }),
          );
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
};

export interface ConnectorFetchOptions {
  readonly policy: ConnectorEgressPolicy;
  /**
   * `error`: none followed. `unauthenticated-get`: bare GET/HEAD follow, each hop re-checked.
   * `same-origin-get` (proxied MCP): bare GET/HEAD follow same-origin 307/308 only. Outside
   * `error`, an unfollowed same-origin 307/308 throws `ConnectorMoved`; the rest are refused.
   */
  readonly redirect: "unauthenticated-get" | "same-origin-get" | "error";
  /** Headers the person chose are sent, which no redirect may carry, whatever their names. */
  readonly ownHeaders?: boolean;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  /** Tests only: synthetic DNS answers. */
  readonly resolver?: ConnectorResolver;
}

export const REDIRECT_REFUSED_MESSAGE =
  "The connector answered with a redirect, which Scient does not follow for this request.";

const redirectRefused = () =>
  new ConnectorEgressRejected({ reason: "redirect", message: REDIRECT_REFUSED_MESSAGE });

const afterRedirect = new WeakSet<Response>();
/** Whether a followed redirect brought this answer, so that another address than the one asked gave it. */
export const cameAfterRedirect = (response: Response) => afterRedirect.has(response);

/** A WHATWG fetch bound to the connector egress policy. */
export const makeConnectorFetch =
  (options: ConnectorFetchOptions): ConnectorFetch =>
  async (input, init) => {
    let target = checkConnectorUrl(input, options.policy);
    if (isConnectorEgressRejected(target)) throw target;
    // A redirect never takes the sign-in exception to another port.
    const redirectPolicy: ConnectorEgressPolicy =
      options.policy.typed === undefined
        ? options.policy
        : { typed: { ...options.policy.typed, otherLoopbackPorts: false } };
    const signals = [AbortSignal.timeout(options.timeoutMs)];
    if (init?.signal) signals.push(init.signal);
    const signal = AbortSignal.any(signals);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const body = init?.body;
    let redirectable =
      options.ownHeaders !== true &&
      (options.redirect === "unauthenticated-get" || options.redirect === "same-origin-get") &&
      (method === "GET" || method === "HEAD") &&
      (body === undefined || body === null);
    headers.forEach((_value, name) => {
      if (REDIRECTABLE_HEADERS[name] !== true) redirectable = false;
    });
    for (let hop = 0; ; hop += 1) {
      const response = await undici().fetch(target, {
        method,
        headers: headers as unknown as Undici.HeadersInit,
        ...(body === undefined || body === null ? {} : { body: body as Undici.BodyInit }),
        redirect: "manual",
        signal,
        dispatcher: agentFor(options.policy, target, options.resolver ?? systemResolver),
      });
      if (response.status >= 300 && response.status < 400 && response.status !== 304) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get("location");
        const resolved =
          location !== null && URL.canParse(location, target.href)
            ? new URL(location, target)
            : undefined;
        const moved =
          options.redirect !== "error" &&
          (response.status === 307 || response.status === 308) &&
          resolved !== undefined &&
          isSameOriginMove(resolved, target)
            ? resolved
            : undefined;
        if (
          !redirectable ||
          resolved === undefined ||
          hop >= MAX_REDIRECTS ||
          (options.redirect === "same-origin-get" && moved === undefined)
        ) {
          if (moved !== undefined && hop === 0 && !redirectable) {
            const checked = checkConnectorUrl(moved, redirectPolicy);
            if (!isConnectorEgressRejected(checked)) throw movedTo(checked);
          }
          throw redirectRefused();
        }
        const next = checkConnectorUrl(resolved, redirectPolicy);
        if (isConnectorEgressRejected(next)) throw next;
        target = next;
        continue;
      }
      const responseHeaders = new Headers();
      response.headers.forEach((value, name) => responseHeaders.append(name, value));
      const status = response.status < 200 ? 502 : response.status;
      const init = { status, statusText: response.statusText, headers: responseHeaders };
      const answer =
        NULL_BODY_STATUSES[status] === true || response.body === null
          ? new Response(null, init)
          : new Response(
              limitBody(
                response.body as unknown as ReadableStream<Uint8Array>,
                options.maxResponseBytes,
              ),
              init,
            );
      if (answer.body === null) await response.body?.cancel().catch(() => undefined);
      if (hop > 0) afterRedirect.add(answer);
      return answer;
    }
  };

/** Probe, OAuth discovery, token, registration and revocation traffic. */
export const controlFetch = (
  policy: ConnectorEgressPolicy,
  signal?: AbortSignal,
): ConnectorFetch => {
  const fetch = makeConnectorFetch({
    policy,
    redirect: "unauthenticated-get",
    timeoutMs: CONNECTOR_CONTROL_TIMEOUT_MS,
    maxResponseBytes: CONNECTOR_CONTROL_MAX_RESPONSE_BYTES,
  });
  return signal === undefined ? fetch : withSignal(fetch, signal);
};

export const proxyFetch = (policy: ConnectorEgressPolicy, ownHeaders = false): ConnectorFetch =>
  makeConnectorFetch({
    policy,
    redirect: "same-origin-get",
    ownHeaders,
    timeoutMs: CONNECTOR_PROXY_BACKSTOP_MS,
    maxResponseBytes: CONNECTOR_MAX_RESPONSE_BYTES,
  });

/** Every request through `fetch` is also aborted by `signal` (connector removal). */
const withSignal =
  (fetch: ConnectorFetch, signal: AbortSignal): ConnectorFetch =>
  (url, init) =>
    fetch(url, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
    });

/** Node's TLS verification failures, as `code` on the socket error. */
const CERTIFICATE_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_UNTRUSTED",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_SIGNATURE_FAILURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

export const UNTRUSTED_CERTIFICATE_MESSAGE =
  "The connector's certificate isn't trusted. For a server on your network, use http:// or install its certificate on this computer.";

const isCertificateFailure = (error: unknown): boolean => {
  for (let current = error, depth = 0; current instanceof Error && depth < 4; depth += 1) {
    const code = (current as { readonly code?: unknown }).code;
    if (typeof code === "string" && CERTIFICATE_CODES.has(code)) return true;
    current = current.cause;
  }
  return false;
};

/** Socket, DNS and HTTP-client codes that say the request could not reach the service. */
const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_FAIL",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETUNREACH",
  "ENETDOWN",
  "EPIPE",
  "EPROTO",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
]);

/**
 * Whether a send failed on the way to the service: a network, DNS, TLS or timeout failure, found
 * by its code or kind. Scient's own address policy, a request it could not build (a header
 * `Headers` refuses) and any other error say nothing about the service, so they are not.
 */
export const isConnectorUnreachable = (error: unknown): boolean => {
  for (let current = error, depth = 0; current instanceof Error && depth < 4; depth += 1) {
    if (isConnectorEgressRejected(current)) return false;
    if (isConnectorExchangeTimeout(current) || current.name === "TimeoutError") return true;
    const code = (current as { readonly code?: unknown }).code;
    if (
      typeof code === "string" &&
      (NETWORK_CODES.has(code) ||
        CERTIFICATE_CODES.has(code) ||
        code.startsWith("ERR_TLS_") ||
        code.startsWith("ERR_SSL_"))
    )
      return true;
    current = current.cause;
  }
  return false;
};

/** User-facing description of an egress failure; never includes upstream content. */
export const describeEgressFailure = (error: unknown): string => {
  // undici reports a refused lookup as `TypeError: fetch failed` with the policy error as cause.
  const reason = error instanceof TypeError && error.cause !== undefined ? error.cause : error;
  if (isConnectorEgressRejected(reason)) return reason.message;
  if (isConnectorExchangeTimeout(reason)) return reason.message;
  if (isConnectorMoved(reason)) return reason.message;
  if (isCertificateFailure(error)) return UNTRUSTED_CERTIFICATE_MESSAGE;
  return reason instanceof Error && reason.name === "TimeoutError"
    ? "The connector did not answer in time."
    : "The connector could not be reached.";
};
