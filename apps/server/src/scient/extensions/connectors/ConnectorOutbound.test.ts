// @effect-diagnostics nodeBuiltinImport:off -- Tests run real local HTTP origins.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import type * as NodeNet from "node:net";
import * as NodePath from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  checkConnectorUrl,
  classifyAddress,
  classifyTypedAddress,
  controlFetch,
  ConnectorEgressRejected,
  ConnectorMoved,
  type ConnectorResolver,
  describeEgressFailure,
  egressPolicyFor,
  isPublicAddress,
  makeConnectorFetch,
  proxyFetch,
  signInEgressPolicy,
  STRICT_EGRESS_POLICY,
  UNTRUSTED_CERTIFICATE_MESSAGE,
} from "./ConnectorOutbound.ts";

interface Received {
  readonly path: string;
  readonly method: string;
  readonly authorization: string | undefined;
  readonly apiKey: string | undefined;
  readonly body: string;
}

interface TestOrigin {
  readonly server: NodeHttp.Server;
  readonly received: Received[];
  readonly origin: string;
}

const startOrigin = async (
  handle: (path: string, response: NodeHttp.ServerResponse) => void,
): Promise<TestOrigin> => {
  const received: Received[] = [];
  const server = NodeHttp.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      received.push({
        path: request.url ?? "/",
        method: request.method ?? "GET",
        authorization: request.headers.authorization,
        apiKey: request.headers["x-api-key"] as string | undefined,
        body,
      });
      handle(request.url ?? "/", response);
    });
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return { server, received, origin: `http://127.0.0.1:${address.port}` };
};

let other: TestOrigin;
let typed: TestOrigin;

beforeAll(async () => {
  other = await startOrigin((_path, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
  typed = await startOrigin((path, response) => {
    if (path === "/same-origin-redirect") {
      response.writeHead(307, { location: "/landing" });
      response.end();
      return;
    }
    if (path === "/close") {
      // A fresh connection per request, so each one runs the socket lookup again.
      response.writeHead(200, { "content-type": "application/json", connection: "close" });
      response.end("{}");
      return;
    }
    if (path === "/cross-origin-redirect") {
      response.writeHead(307, { location: `${other.origin}/steal` });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
});

afterAll(async () => {
  for (const { server } of [other, typed]) {
    server.closeAllConnections();
    const closed = Promise.withResolvers<void>();
    server.close(() => closed.resolve());
    await closed.promise;
  }
});

describe("connector egress policy", () => {
  it("allows https anywhere public and plain http only to the exact loopback origin typed", () => {
    const loopback = egressPolicyFor("http://127.0.0.1:8080/mcp", { type: "url" });
    expect(
      String(checkConnectorUrl("https://mcp.example.com/mcp#frag", STRICT_EGRESS_POLICY)),
    ).toBe("https://mcp.example.com/mcp");
    expect(checkConnectorUrl("http://127.0.0.1:8080/other", loopback)).toBeInstanceOf(URL);
    for (const url of [
      "http://127.0.0.1:8081/mcp",
      "http://localhost:8080/mcp",
      "https://127.0.0.1:8080/mcp",
      "http://mcp.example.com/mcp",
      "http://2130706433:8081/",
      "http://0x7f.1:8081/",
    ]) {
      expect(checkConnectorUrl(url, loopback)).toBeInstanceOf(ConnectorEgressRejected);
    }
  });

  it("never grants loopback to a typed public address or to registry and plugin sources", () => {
    const publicTyped = egressPolicyFor("https://mcp.example.com/mcp", { type: "url" });
    const registry = egressPolicyFor("http://127.0.0.1:8080/mcp", { type: "registry" });
    for (const policy of [publicTyped, registry]) {
      for (const url of [
        "http://127.0.0.1:8080/mcp",
        "https://localhost/mcp",
        "https://[::1]/mcp",
        "https://[::ffff:127.0.0.1]/mcp",
      ]) {
        expect(checkConnectorUrl(url, policy)).toBeInstanceOf(ConnectorEgressRejected);
      }
    }
    expect(
      checkConnectorUrl("https://user:pass@mcp.example.com/mcp", STRICT_EGRESS_POLICY),
    ).toBeInstanceOf(ConnectorEgressRejected);
    expect(checkConnectorUrl("ftp://mcp.example.com/mcp", STRICT_EGRESS_POLICY)).toBeInstanceOf(
      ConnectorEgressRejected,
    );
  });

  it("classifies special-use, translation and embedded-private IPv6 as non-public", () => {
    for (const address of [
      "::",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fec0::1",
      "ff02::1",
      "64:ff9b::a00:1",
      "64:ff9b:1::a00:1",
      "100::1",
      "2001:db8::1",
      "2001:0:4136:e378::1",
      "2001:2::1",
      "2002:a00:1::1",
      "3fff::1",
      "::ffff:10.0.0.1",
      "::ffff:a00:1",
      "::10.0.0.1",
      "0:0:0:0:0:ffff:7f00:1",
      "10.1.2.3",
      "100.64.0.1",
      "169.254.169.254",
      "192.88.99.1",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of [
      "8.8.8.8",
      "2606:4700:4700::1111",
      "2002:808:808::1",
      "::ffff:8.8.8.8",
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
    for (const host of ["[fec0::1]", "[64:ff9b:1::a00:1]", "[2002:a00:1::1]", "[::ffff:a00:1]"]) {
      expect(checkConnectorUrl(`https://${host}/mcp`, STRICT_EGRESS_POLICY)).toBeInstanceOf(
        ConnectorEgressRejected,
      );
    }
  });

  it("checks the resolved address of a hostname before connecting", async () => {
    const fetch = makeConnectorFetch({
      policy: STRICT_EGRESS_POLICY,
      redirect: "error",
      timeoutMs: 5_000,
      maxResponseBytes: 1024,
    });
    // `localhost.` resolves to loopback but is not the loopback origin the user typed.
    const failure = await fetch("https://localhost./mcp").then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure instanceof Error ? failure.cause : undefined).toBeInstanceOf(
      ConnectorEgressRejected,
    );
    expect(describeEgressFailure(failure)).toContain("an address this connector may not use");
  });
});

describe("connector redirects", () => {
  const policy = () => egressPolicyFor(`${typed.origin}/mcp`, { type: "url" });

  it("never replays credentials or token-request bodies through a redirect", async () => {
    const fetch = controlFetch(policy());
    const before = typed.received.length;
    for (const init of [
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "refresh_token=SYNTHETIC_REFRESH&client_secret=SYNTHETIC_CLIENT",
      },
      { method: "GET", headers: { authorization: "Bearer SYNTHETIC_TOKEN" } },
      { method: "GET", headers: { "x-api-key": "SYNTHETIC_KEY" } },
    ]) {
      const failure = await fetch(`${typed.origin}/same-origin-redirect`, init).then(
        () => undefined,
        (error: unknown) => error,
      );
      // SCIENT-FORK: owner Decision 8 (2026-12-07): offered as a move, never followed.
      expect(failure).toBeInstanceOf(ConnectorMoved);
    }
    const followed = typed.received.slice(before).map((entry) => entry.path);
    expect(followed).toEqual([
      "/same-origin-redirect",
      "/same-origin-redirect",
      "/same-origin-redirect",
    ]);
  });

  it("follows unauthenticated discovery redirects only within the policy", async () => {
    const fetch = controlFetch(policy());
    const response = await fetch(`${typed.origin}/same-origin-redirect`, {
      headers: { accept: "application/json", "mcp-protocol-version": "2025-11-25" },
    });
    expect(response.status).toBe(200);
    expect(typed.received.at(-1)?.path).toBe("/landing");

    // Another loopback origin was never typed, so even a bare GET cannot reach it.
    const crossOrigin = await fetch(`${typed.origin}/cross-origin-redirect`).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(crossOrigin).toBeInstanceOf(ConnectorEgressRejected);
    expect(other.received).toEqual([]);
  });
});

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) =>
      error instanceof TypeError && error.cause !== undefined ? error.cause : error,
  );

/** Synthetic DNS: `lab.test` answers whatever the test last set. */
const syntheticDns = () => {
  const state = { answers: [] as ReadonlyArray<string> };
  const resolver: ConnectorResolver = async (hostname) =>
    hostname === "lab.test"
      ? state.answers.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))
      : [];
  return { state, resolver };
};

describe("typed private and local addresses", () => {
  it("classifies addresses into public, private, loopback and special-use", () => {
    const table: Record<string, ReadonlyArray<string>> = {
      private: [
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.20",
        "100.64.0.1",
        "fd12:3456::1",
        "fc00::1",
        "::ffff:10.0.0.1",
      ],
      loopback: ["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"],
      special: [
        "169.254.169.254",
        "169.254.1.1",
        "fe80::1",
        "fd00:ec2::254",
        "0.0.0.0",
        "255.255.255.255",
        "224.0.0.1",
        "ff02::1",
        "::",
        "192.0.2.1",
        "198.51.100.1",
        "203.0.113.1",
        "2001:db8::1",
        "198.18.0.1",
        "64:ff9b::a00:1",
        "2002:a00:1::1",
      ],
      public: ["8.8.8.8", "2606:4700:4700::1111", "::ffff:8.8.8.8"],
    };
    for (const [kind, addresses] of Object.entries(table)) {
      for (const address of addresses) expect(classifyAddress(address), address).toBe(kind);
    }
  });

  it("allows the exact typed private origin over http and https, and nothing else private", () => {
    for (const typed of [
      "http://192.168.1.20:8080/mcp",
      "https://10.0.0.5/mcp",
      "http://[fd12::5]:9000/mcp",
    ]) {
      const policy = egressPolicyFor(typed, { type: "url" }, "private");
      expect(checkConnectorUrl(`${new URL(typed).origin}/other`, policy), typed).toBeInstanceOf(
        URL,
      );
    }
    const policy = egressPolicyFor("http://192.168.1.20:8080/mcp", { type: "url" }, "private");
    for (const url of [
      "http://192.168.1.20:8081/mcp",
      "https://192.168.1.21/mcp",
      "http://10.0.0.6:8080/token",
      "http://127.0.0.1:8080/mcp",
      "http://localhost:8080/mcp",
    ]) {
      expect(checkConnectorUrl(url, policy), url).toBeInstanceOf(ConnectorEgressRejected);
    }
    // A private class never earns another port, even while signing in.
    expect(
      checkConnectorUrl("http://192.168.1.20:8081/authorize", signInEgressPolicy(policy)),
    ).toBeInstanceOf(ConnectorEgressRejected);
  });

  it("refuses link-local, metadata and other special-use addresses even when typed", async () => {
    for (const typed of [
      "http://169.254.169.254/mcp",
      "http://[fe80::1]/mcp",
      "http://[fd00:ec2::254]/mcp",
    ]) {
      const classified = await classifyTypedAddress(typed);
      expect(classified, typed).toBeInstanceOf(ConnectorEgressRejected);
      expect((classified as ConnectorEgressRejected).message).toContain(
        "link-local or cloud metadata",
      );
      const legacy = checkConnectorUrl(typed, egressPolicyFor(typed, { type: "url" }));
      expect(legacy, typed).toBeInstanceOf(ConnectorEgressRejected);
    }
  });

  it("pins a typed name's class from every answer when it is added", async () => {
    const { state, resolver } = syntheticDns();
    const classify = (answers: ReadonlyArray<string>) => {
      state.answers = answers;
      return classifyTypedAddress("http://lab.test:8080/mcp", resolver);
    };
    expect(await classify(["192.168.1.20", "fd12::5"])).toBe("private");
    // A name that resolves to loopback is not loopback syntax: exact origin only.
    expect(await classify(["127.0.0.1"])).toBe("private");
    expect(await classify(["192.168.1.20", "8.8.8.8"])).toBe("public");
    expect(await classify(["8.8.8.8"])).toBe("public");
    expect(await classify([])).toBe("public");
    expect(await classifyTypedAddress("http://localhost:8080/mcp", resolver)).toBe("loopback");
    expect(await classifyTypedAddress("http://[::1]:8080/mcp", resolver)).toBe("loopback");
    expect(await classifyTypedAddress("http://10.0.0.5/mcp", resolver)).toBe("private");
  });

  it("keeps registry, plugin and catalog addresses strict, and older records to loopback syntax", () => {
    for (const source of [
      { type: "registry" },
      { type: "plugin" },
      { type: "catalog" },
      { type: "local" },
    ]) {
      for (const [url, addressClass] of [
        ["http://192.168.1.20/mcp", "private"],
        ["http://127.0.0.1:8080/mcp", "loopback"],
      ] as const) {
        const policy = egressPolicyFor(url, source, addressClass);
        expect(checkConnectorUrl(url, policy), `${source.type} ${url}`).toBeInstanceOf(
          ConnectorEgressRejected,
        );
      }
    }
    // An older typed record has no class: a private address stays strict, loopback syntax keeps
    // its exact origin and earns no other port.
    expect(
      checkConnectorUrl(
        "http://192.168.1.20/mcp",
        egressPolicyFor("http://192.168.1.20/mcp", { type: "url" }),
      ),
    ).toBeInstanceOf(ConnectorEgressRejected);
    const legacy = egressPolicyFor("http://127.0.0.1:8080/mcp", { type: "url" });
    expect(checkConnectorUrl("http://127.0.0.1:8080/mcp", legacy)).toBeInstanceOf(URL);
    expect(
      checkConnectorUrl("http://127.0.0.1:8081/authorize", signInEgressPolicy(legacy)),
    ).toBeInstanceOf(ConnectorEgressRejected);
    // A name stored as loopback without loopback syntax gets nothing.
    expect(
      checkConnectorUrl(
        "http://lab.test/mcp",
        egressPolicyFor("http://lab.test/mcp", { type: "url" }, "loopback"),
      ),
    ).toBeInstanceOf(ConnectorEgressRejected);
  });

  it("lets a typed loopback host's sign-in reach its other ports, same host and scheme only", () => {
    const endpoint = egressPolicyFor("http://127.0.0.1:8080/mcp", { type: "url" }, "loopback");
    const signIn = signInEgressPolicy(endpoint);
    expect(checkConnectorUrl("http://127.0.0.1:9000/token", signIn)).toBeInstanceOf(URL);
    for (const url of [
      "https://127.0.0.1:9000/token",
      "http://localhost:9000/token",
      "http://127.0.0.2:9000/token",
      "http://192.168.1.20:9000/token",
    ]) {
      expect(checkConnectorUrl(url, signIn), url).toBeInstanceOf(ConnectorEgressRejected);
    }
    // MCP traffic never takes the sign-in exception.
    expect(checkConnectorUrl("http://127.0.0.1:9000/mcp", endpoint)).toBeInstanceOf(
      ConnectorEgressRejected,
    );
  });
});

describe("typed address classes at the socket", () => {
  const fetchWith = (
    policyFor: string,
    addressClass: "private" | "loopback" | undefined,
    resolver: ConnectorResolver,
  ) =>
    makeConnectorFetch({
      policy: egressPolicyFor(policyFor, { type: "url" }, addressClass),
      redirect: "error",
      timeoutMs: 5_000,
      maxResponseBytes: 1024,
      resolver,
    });

  it("refuses a private name once it resolves public, without contacting anyone", async () => {
    const { state, resolver } = syntheticDns();
    const port = new URL(typed.origin).port;
    const fetch = fetchWith(`http://lab.test:${port}/mcp`, "private", resolver);
    state.answers = ["127.0.0.1"];
    expect((await fetch(`http://lab.test:${port}/close`)).status).toBe(200);
    const reached = typed.received.length;
    for (const answers of [["8.8.8.8"], ["127.0.0.1", "8.8.8.8"], ["169.254.169.254"], []]) {
      state.answers = answers;
      const failure = await failureOf(fetch(`http://lab.test:${port}/close`));
      expect(failure, answers.join()).toBeInstanceOf(ConnectorEgressRejected);
    }
    expect(typed.received.length).toBe(reached);
  });

  it("never lets a public name reach a private or loopback address", async () => {
    const { state, resolver } = syntheticDns();
    const port = new URL(typed.origin).port;
    const fetch = fetchWith(`https://lab.test:${port}/mcp`, undefined, resolver);
    const reached = typed.received.length;
    for (const answers of [["127.0.0.1"], ["192.168.1.20"], ["8.8.8.8", "127.0.0.1"]]) {
      state.answers = answers;
      expect(await failureOf(fetch(`https://lab.test:${port}/mcp`)), answers.join()).toBeInstanceOf(
        ConnectorEgressRejected,
      );
    }
    expect(typed.received.length).toBe(reached);
  });

  it("keeps a private name's other ports strict", async () => {
    const { state, resolver } = syntheticDns();
    state.answers = ["127.0.0.1"];
    const port = new URL(typed.origin).port;
    const otherPort = new URL(other.origin).port;
    const fetch = fetchWith(`https://lab.test:${port}/mcp`, "private", resolver);
    expect(await failureOf(fetch(`https://lab.test:${otherPort}/mcp`))).toBeInstanceOf(
      ConnectorEgressRejected,
    );
    expect(other.received).toEqual([]);
  });

  it("reaches a typed loopback host's other port only while signing in, never by redirect", async () => {
    const endpoint = egressPolicyFor(`${typed.origin}/mcp`, { type: "url" }, "loopback");
    const signIn = controlFetch(signInEgressPolicy(endpoint));
    expect((await signIn(`${other.origin}/token`)).status).toBe(200);
    expect(other.received.map((entry) => entry.path)).toEqual(["/token"]);
    other.received.length = 0;
    expect(await failureOf(signIn(`${typed.origin}/cross-origin-redirect`))).toBeInstanceOf(
      ConnectorEgressRejected,
    );
    expect(await failureOf(controlFetch(endpoint)(`${other.origin}/token`))).toBeInstanceOf(
      ConnectorEgressRejected,
    );
    expect(other.received).toEqual([]);
  });
});

// SCIENT-FORK:START — live finding L1: a self-signed lab server gets its own message.
describe("connector certificates", () => {
  const fixtures = NodePath.join(import.meta.dirname, "../../../peer/fixtures");
  let server: NodeHttps.Server;
  let origin: string;

  beforeAll(async () => {
    server = NodeHttps.createServer(
      {
        key: NodeFS.readFileSync(NodePath.join(fixtures, "localhost-key.pem")),
        cert: NodeFS.readFileSync(NodePath.join(fixtures, "localhost-cert.pem")),
      },
      (_request, response) => response.end("{}"),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `https://localhost:${(server.address() as NodeNet.AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const failureAt = (url: string) =>
    makeConnectorFetch({
      policy: egressPolicyFor(url, { type: "url" }, "loopback"),
      redirect: "error",
      timeoutMs: 5_000,
      maxResponseBytes: 1024,
    })(url).then(
      () => undefined,
      (error: unknown) => error,
    );

  it("says an untrusted certificate is the problem, not reachability", async () => {
    expect(describeEgressFailure(await failureAt(`${origin}/mcp`))).toBe(
      UNTRUSTED_CERTIFICATE_MESSAGE,
    );
    // A closed port keeps the reachability message.
    expect(describeEgressFailure(await failureAt("https://localhost:1/mcp"))).toBe(
      "The connector could not be reached.",
    );
  });
});
// SCIENT-FORK:END

// SCIENT-FORK:START — owner Decision 8 (2026-12-07): same-origin moves.
describe("connector moves", () => {
  let moving: TestOrigin;
  const routes: Record<string, (origin: string) => readonly [number, string | undefined]> = {
    "/mcp": () => [307, "/mcp/"],
    "/mcp-308": () => [308, "/mcp/"],
    "/mcp-301": () => [301, "/mcp/"],
    "/mcp-302": () => [302, "/mcp/"],
    "/mcp?team=7": () => [307, "/mcp/?team=7"],
    "/query-changed": () => [307, "/mcp/?team=8"],
    "/fragment": () => [307, "/mcp/#top"],
    "/userinfo": (origin) => [307, origin.replace("http://", "http://someone:pw@") + "/mcp/"],
    "/malformed": () => [307, "http://[::1"],
    "/no-location": () => [307, undefined],
    "/cross": () => [307, `${other.origin}/mcp/`],
    "/loop-a": () => [307, "/loop-b"],
    "/loop-b": () => [307, "/loop-a"],
  };

  beforeAll(async () => {
    moving = await startOrigin((path, response) => {
      const route = routes[path]?.(moving.origin);
      if (route === undefined) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("{}");
        return;
      }
      response.writeHead(route[0], route[1] === undefined ? {} : { location: route[1] });
      response.end();
    });
  });

  afterAll(async () => {
    moving.server.closeAllConnections();
    const closed = Promise.withResolvers<void>();
    moving.server.close(() => closed.resolve());
    await closed.promise;
  });

  const policy = () => egressPolicyFor(`${moving.origin}/mcp`, { type: "url" });
  const settle = (promise: Promise<Response>) =>
    promise.then(
      (response) => response.status,
      (error: unknown) => error,
    );
  const reachedNewPath = () => moving.received.filter((entry) => entry.path.startsWith("/mcp/"));

  it("follows a same-origin 307 or 308 only for a bare GET at the proxy", async () => {
    const fetch = proxyFetch(policy());
    const before = moving.received.length;
    for (const path of ["/mcp", "/mcp-308"]) {
      expect(
        await settle(
          fetch(`${moving.origin}${path}`, { headers: { accept: "text/event-stream" } }),
        ),
      ).toBe(200);
    }
    expect(moving.received.slice(before).map((entry) => entry.path)).toEqual([
      "/mcp",
      "/mcp/",
      "/mcp-308",
      "/mcp/",
    ]);
  });

  it("offers the move, and sends nothing to it, for bodies, credentials, sessions and custom headers", async () => {
    const before = reachedNewPath().length;
    for (const fetch of [proxyFetch(policy()), controlFetch(policy())]) {
      for (const init of [
        { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
        { method: "GET", headers: { authorization: "Bearer SYNTHETIC_TOKEN" } },
        { method: "GET", headers: { "x-api-key": "SYNTHETIC_KEY" } },
        { method: "GET", headers: { "mcp-session-id": "SYNTHETIC_SESSION" } },
        { method: "GET", headers: { "last-event-id": "SYNTHETIC_RESUME" } },
        { method: "GET", headers: { cookie: "sid=SYNTHETIC_COOKIE" } },
        { method: "DELETE", headers: { "mcp-session-id": "SYNTHETIC_SESSION" } },
      ]) {
        for (const path of ["/mcp", "/mcp-308"]) {
          const failure = await settle(fetch(`${moving.origin}${path}`, init));
          expect(failure).toBeInstanceOf(ConnectorMoved);
          expect((failure as ConnectorMoved).url).toBe(`${moving.origin}/mcp/`);
          expect(describeEgressFailure(failure)).toBe(
            `The connector moved to ${moving.origin}/mcp/.`,
          );
        }
      }
    }
    expect(reachedNewPath().length).toBe(before);
  });

  it("keeps the request's query out of the move it shows", async () => {
    const failure = await settle(
      proxyFetch(policy())(`${moving.origin}/mcp?team=7`, { method: "POST", body: "{}" }),
    );
    expect(failure).toBeInstanceOf(ConnectorMoved);
    expect((failure as ConnectorMoved).url).toBe(`${moving.origin}/mcp/`);
    expect((failure as ConnectorMoved).message).not.toContain("team");
  });

  it("refuses other redirects as before: 301/302, cross-origin, user info, fragment, a changed query, malformed or missing", async () => {
    const before = moving.received.length;
    const paths = [
      "/mcp-301",
      "/mcp-302",
      "/cross",
      "/userinfo",
      "/fragment",
      "/query-changed",
      "/malformed",
      "/no-location",
    ];
    for (const path of paths) {
      for (const init of [{ method: "POST", body: "{}" }, { method: "GET" }]) {
        const failure = await settle(proxyFetch(policy())(`${moving.origin}${path}`, init));
        expect(failure, path).toBeInstanceOf(ConnectorEgressRejected);
        expect((failure as ConnectorEgressRejected).reason).toBe("redirect");
      }
    }
    expect(moving.received.slice(before).map((entry) => entry.path)).toEqual(
      paths.flatMap((path) => [path, path]),
    );
    expect(other.received.filter((entry) => entry.path === "/mcp/")).toEqual([]);
  });

  it("stops a redirect loop at the hop cap", async () => {
    const before = moving.received.length;
    const failure = await settle(proxyFetch(policy())(`${moving.origin}/loop-a`));
    expect(failure).toBeInstanceOf(ConnectorEgressRejected);
    expect(moving.received.length - before).toBe(6);
  });
});
// SCIENT-FORK:END
