import { describe, expect, it } from "vite-plus/test";
import type { AuthMethod } from "effect-acp/compat";
import { signInProblem, supportsAntigravityBrowser } from "./antigravitySignIn.ts";

// The real 1.6.4 and 1.6.5 initialize replies omit the method type.
const google = { id: "oauth-personal", name: "Continue with Google" };
it.each([
  { name: "native", methods: [google], allowed: true },
  { name: "agent", methods: [{ ...google, type: "agent" }], allowed: true },
  { name: "terminal", methods: [{ ...google, type: "terminal" }], allowed: false },
  { name: "missing", methods: [], allowed: false },
] satisfies Array<{ name: string; methods: AuthMethod[]; allowed: boolean }>)(
  "checks the $name Google sign-in method when qualifying or starting agy",
  ({ methods, allowed }) => {
    const info = {
      agentInfo: { name: "Antigravity ACP Server", version: "1.6.5" },
      protocolVersion: 2,
      authMethods: methods,
    };
    expect(supportsAntigravityBrowser(info, "1.6.5")).toBe(allowed);
    expect(supportsAntigravityBrowser({ ...info, protocolVersion: 3 }, "1.6.5")).toBe(false);
  },
);

describe("Antigravity connection guidance", () => {
  it("keeps specific failures when output streams finish in either order", () => {
    expect(signInProblem("invalid_grant", "offline")).toBe("invalid");
    expect(signInProblem("network error", "invalid")).toBe("invalid");
  });

  it.each([
    ["dial tcp: lookup accounts.google.com: no such host", "dns"],
    ["proxyconnect tcp: connection refused", "proxy"],
    [
      "tls: failed to verify certificate: x509: certificate signed by unknown authority",
      "certificate",
    ],
    ["dial tcp [2001:db8::1]:443: network is unreachable", "offline"],
    ["dial tcp 192.0.2.1:443: i/o timeout", "offline"],
    ["oauth2: invalid_grant", "invalid"],
    ["access_denied", "denied"],
    ["A terminal session is running in a private folder", "busy"],
    ["Temporary network error while exchanging authorization code", "offline"],
    ["Network or proxy error while exchanging authorization code", "offline"],
    ["Unable to establish a secure connection due to a TLS certificate error", "certificate"],
    ["Google sign-in was canceled or access was denied", "denied"],
    ["login timed out after 5 minutes", "expired"],
    ["no route to host", "offline"],
    ["connect: operation timed out", "offline"],
    ["unexpected EOF", "offline"],
    ["connectex: A connection attempt failed", "offline"],
    ["The target machine actively refused it", "offline"],
    ["An existing connection was forcibly closed by the remote host", "offline"],
    ["An established connection was aborted by the software in your host machine", "offline"],
    ["wsarecv: WSAECONNRESET", "offline"],
    ["wsasend: WSAECONNABORTED", "offline"],
    ["[Errno 11001] getaddrinfo failed", "dns"],
    ["unknown flag: --login", "unsupported"],
    ["flag provided but not defined: -login", "unsupported"],
    ["Error: flags provided but not defined: -login", "unsupported"],
    ["unknown flag: --login-other", undefined],
    ["unknown flag: --other", undefined],
    ["secret provider output", undefined],
  ])("reduces %s to a fixed category", (text, expected) => {
    expect(signInProblem(text)).toBe(expected);
  });
});
