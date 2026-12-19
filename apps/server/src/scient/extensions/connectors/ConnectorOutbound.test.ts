// oxlint-disable effecttsgo/node-builtin-import -- Tests run real local HTTP origins.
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
  isConnectorUnreachable,
  isPublicAddress,
  makeConnectorFetch,
  proxyFetch,
  signInEgressPolicy,
  STRICT_EGRESS_POLICY,
  UNTRUSTED_CERTIFICATE_MESSAGE,
} from "./ConnectorOutbound.ts";

interface TestOrigin {
  readonly server: NodeHttp.Server;
  readonly received: string[];
  readonly origin: string;
}

const startOrigin = async (
  handle: (path: string, response: NodeHttp.ServerResponse) => void,
): Promise<TestOrigin> => {
  const received: string[] = [];
  const server = NodeHttp.createServer((request, response) => {
    request.on("end", () => {
      received.push(request.url ?? "/");
      handle(request.url ?? "/", response);
    });
    request.resume();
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
  const redirects: Record<string, readonly [number, string]> = {
    "/same-origin-redirect": [307, "/landing"],
    "/cross-origin-redirect": [307, `${other.origin}/steal`],
    "/mcp": [307, "/mcp/"],
    "/mcp-308": [308, "/mcp/"],
    "/mcp-301": [301, "/mcp/"],
    "/mcp?team=7": [307, "/mcp/?team=7"],
    "/query-changed": [307, "/mcp/?team=8"],
    "/malformed": [307, "http://[::1"],
    "/cross": [307, `${other.origin}/mcp/`],
  };
  typed = await startOrigin((path, response) => {
    const redirect = redirects[path];
    if (redirect) {
      response.writeHead(redirect[0], { location: redirect[1] });
      response.end();
      return;
    }
    if (path === "/close") {
      // A fresh connection per request, so each one runs the socket lookup again.
      response.writeHead(200, { "content-type": "application/json", connection: "close" });
      response.end("{}");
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
      // Offered as a move, never followed.
      expect(failure).toBeInstanceOf(ConnectorMoved);
    }
    const followed = typed.received.slice(before);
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
    expect(typed.received.at(-1)).toBe("/landing");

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
      private: ["10.1.2.3", "172.16.0.1", "100.64.0.1", "fd12:3456::1", "::ffff:10.0.0.1"],
      loopback: ["127.8.9.10", "::1", "::ffff:127.0.0.1"],
      special: ["169.254.169.254", "fd00:ec2::254", "fe80::1", "0.0.0.0", "2001:db8::1"],
      public: ["8.8.8.8", "2606:4700:4700::1111"],
    };
    for (const [kind, addresses] of Object.entries(table)) {
      for (const address of addresses) expect(classifyAddress(address), address).toBe(kind);
    }
  });

  it("allows only the exact typed private origin, over http or https", () => {
    const policy = egressPolicyFor("http://192.168.1.20:8080/mcp", { type: "url" }, "private");
    expect(checkConnectorUrl("http://192.168.1.20:8080/other", policy)).toBeInstanceOf(URL);
    for (const url of [
      "http://192.168.1.20:8081/mcp",
      "https://192.168.1.21/mcp",
      "http://127.0.0.1:8080/mcp",
    ]) {
      expect(checkConnectorUrl(url, policy), url).toBeInstanceOf(ConnectorEgressRejected);
    }
    // A private class never earns another port, even while signing in.
    expect(
      checkConnectorUrl("http://192.168.1.20:8081/authorize", signInEgressPolicy(policy)),
    ).toBeInstanceOf(ConnectorEgressRejected);
  });

  it("refuses link-local and metadata addresses even when typed", async () => {
    for (const typed of ["http://169.254.169.254/mcp", "http://[fd00:ec2::254]/mcp"]) {
      const classified = await classifyTypedAddress(typed);
      expect(classified, typed).toBeInstanceOf(ConnectorEgressRejected);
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
    expect(await classify([])).toBe("public");
    expect(await classifyTypedAddress("http://localhost:8080/mcp", resolver)).toBe("loopback");
  });

  it("keeps registry, plugin and catalog addresses strict, and older records to loopback syntax", () => {
    for (const type of ["registry", "plugin", "catalog"]) {
      const url = "http://192.168.1.20/mcp";
      expect(
        checkConnectorUrl(url, egressPolicyFor(url, { type }, "private")),
        type,
      ).toBeInstanceOf(ConnectorEgressRejected);
    }
    // An older typed record has no class: private stays strict, loopback syntax keeps only its origin.
    const lan = "http://192.168.1.20/mcp";
    expect(checkConnectorUrl(lan, egressPolicyFor(lan, { type: "url" }))).toBeInstanceOf(
      ConnectorEgressRejected,
    );
    const legacy = egressPolicyFor("http://127.0.0.1:8080/mcp", { type: "url" });
    expect(checkConnectorUrl("http://127.0.0.1:8080/mcp", legacy)).toBeInstanceOf(URL);
    expect(
      checkConnectorUrl("http://127.0.0.1:8081/authorize", signInEgressPolicy(legacy)),
    ).toBeInstanceOf(ConnectorEgressRejected);
  });

  it("lets a typed loopback host's sign-in reach its other ports, same host and scheme only", () => {
    const endpoint = egressPolicyFor("http://127.0.0.1:8080/mcp", { type: "url" }, "loopback");
    const signIn = signInEgressPolicy(endpoint);
    expect(checkConnectorUrl("http://127.0.0.1:9000/token", signIn)).toBeInstanceOf(URL);
    for (const url of ["https://127.0.0.1:9000/token", "http://localhost:9000/token"]) {
      expect(checkConnectorUrl(url, signIn), url).toBeInstanceOf(ConnectorEgressRejected);
    }
    // MCP traffic never takes the sign-in exception.
    expect(checkConnectorUrl("http://127.0.0.1:9000/mcp", endpoint)).toBeInstanceOf(
      ConnectorEgressRejected,
    );
  });
});

describe("typed address classes at the socket", () => {
  it("refuses a name whose answers leave its class, without contacting anyone", async () => {
    const { state, resolver } = syntheticDns();
    const port = new URL(typed.origin).port;
    const fetchAs = (addressClass: "private" | undefined) =>
      makeConnectorFetch({
        policy: egressPolicyFor(`http://lab.test:${port}/mcp`, { type: "url" }, addressClass),
        redirect: "error",
        timeoutMs: 5_000,
        maxResponseBytes: 1024,
        resolver,
      });
    const privateName = fetchAs("private");
    state.answers = ["127.0.0.1"];
    expect((await privateName(`http://lab.test:${port}/close`)).status).toBe(200);
    const reached = typed.received.length;
    for (const answers of [["8.8.8.8"], ["127.0.0.1", "8.8.8.8"], ["169.254.169.254"], []]) {
      state.answers = answers;
      const failure = await failureOf(privateName(`http://lab.test:${port}/close`));
      expect(failure, answers.join()).toBeInstanceOf(ConnectorEgressRejected);
    }
    // A public name never reaches a private or loopback address.
    const publicName = fetchAs(undefined);
    for (const answers of [["127.0.0.1"], ["192.168.1.20"], ["8.8.8.8", "127.0.0.1"]]) {
      state.answers = answers;
      const failure = await failureOf(publicName(`https://lab.test:${port}/mcp`));
      expect(failure, answers.join()).toBeInstanceOf(ConnectorEgressRejected);
    }
    expect(typed.received.length).toBe(reached);
  });

  it("keeps a private name's other ports strict", async () => {
    const { state, resolver } = syntheticDns();
    state.answers = ["127.0.0.1"];
    const port = new URL(typed.origin).port;
    const otherPort = new URL(other.origin).port;
    const fetch = makeConnectorFetch({
      policy: egressPolicyFor(`https://lab.test:${port}/mcp`, { type: "url" }, "private"),
      redirect: "error",
      timeoutMs: 5_000,
      maxResponseBytes: 1024,
      resolver,
    });
    const before = other.received.length;
    expect(await failureOf(fetch(`https://lab.test:${otherPort}/mcp`))).toBeInstanceOf(
      ConnectorEgressRejected,
    );
    expect(other.received.length).toBe(before);
  });

  it("reaches a typed loopback host's other port only while signing in, never by redirect", async () => {
    const endpoint = egressPolicyFor(`${typed.origin}/mcp`, { type: "url" }, "loopback");
    const signIn = controlFetch(signInEgressPolicy(endpoint));
    expect((await signIn(`${other.origin}/token`)).status).toBe(200);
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

describe("connector moves", () => {
  const fetch = () => proxyFetch(egressPolicyFor(`${typed.origin}/mcp`, { type: "url" }));
  const settle = (promise: Promise<Response>) =>
    promise.then(
      (response) => response.status,
      (error: unknown) => error,
    );

  it("follows a same-origin 307 or 308 only for a bare GET", async () => {
    const before = typed.received.length;
    for (const path of ["/mcp", "/mcp-308"])
      expect(await settle(fetch()(`${typed.origin}${path}`))).toBe(200);
    expect(typed.received.slice(before)).toEqual(["/mcp", "/mcp/", "/mcp-308", "/mcp/"]);
  });

  it("offers the move, and sends nothing to it, for bodies, credentials and sessions", async () => {
    const before = typed.received.length;
    for (const init of [
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
      { method: "GET", headers: { authorization: "Bearer SYNTHETIC_TOKEN" } },
      { method: "GET", headers: { "mcp-session-id": "SYNTHETIC_SESSION" } },
      { method: "GET", headers: { cookie: "sid=SYNTHETIC_COOKIE" } },
      { method: "DELETE" },
    ]) {
      const failure = await settle(fetch()(`${typed.origin}/mcp?team=7`, init));
      expect(failure).toBeInstanceOf(ConnectorMoved);
      // Origin and path only: the request's query stays out of what is shown.
      expect((failure as ConnectorMoved).url).toBe(`${typed.origin}/mcp/`);
    }
    expect(typed.received.slice(before).filter((path) => path.startsWith("/mcp/"))).toEqual([]);
  });

  it("refuses other redirects as before: 301, cross-origin, a changed query, malformed", async () => {
    for (const path of ["/mcp-301", "/cross", "/query-changed", "/malformed"]) {
      const failure = await settle(
        fetch()(`${typed.origin}${path}`, { method: "POST", body: "{}" }),
      );
      expect(failure, path).toBeInstanceOf(ConnectorEgressRejected);
      expect((failure as ConnectorEgressRejected).reason).toBe("redirect");
    }
    expect(other.received).not.toContain("/mcp/");
  });
});

describe("connector outages", () => {
  const coded = (code: string) => Object.assign(new Error("socket"), { code });

  it("counts network, TLS and timeout failures as the connector being unreachable", () => {
    expect(
      isConnectorUnreachable(new TypeError("fetch failed", { cause: coded("ECONNREFUSED") })),
    ).toBe(true);
    expect(isConnectorUnreachable(coded("ENOTFOUND"))).toBe(true);
    expect(isConnectorUnreachable(coded("CERT_HAS_EXPIRED"))).toBe(true);
    expect(isConnectorUnreachable(coded("ERR_TLS_CERT_ALTNAME_INVALID"))).toBe(true);
    expect(isConnectorUnreachable(new DOMException("timed out", "TimeoutError"))).toBe(true);
  });

  it("keeps requests that failed before leaving the computer out of outages", () => {
    const construction = (() => {
      try {
        return new Headers({ authorization: "Bearer \u0100" });
      } catch (error) {
        return error;
      }
    })();
    expect(construction).toBeInstanceOf(TypeError);
    expect(isConnectorUnreachable(construction)).toBe(false);
    expect(isConnectorUnreachable(new Error("something else"))).toBe(false);
    expect(isConnectorUnreachable("not an error")).toBe(false);
    expect(
      isConnectorUnreachable(
        new ConnectorEgressRejected({ reason: "blocked-address", message: "blocked" }),
      ),
    ).toBe(false);
  });
});
