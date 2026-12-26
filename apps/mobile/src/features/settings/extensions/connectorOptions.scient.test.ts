import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import { expect, it } from "vite-plus/test";

import { needsComputerSignIn, phoneCallbackOrigin, projectChange } from "./connectorOptions";

it("uses the connected HTTPS tunnel or direct origin, never a desktop-only or path-scoped callback", () => {
  expect(phoneCallbackOrigin("RelayConnectionTarget", "https://host.example/")).toBe(
    "https://host.example",
  );
  expect(phoneCallbackOrigin("BearerConnectionTarget", "https://server.example:8443")).toBe(
    "https://server.example:8443",
  );
  expect(phoneCallbackOrigin("SshConnectionTarget", "https://host.example")).toBeNull();
  for (const url of [
    "not an address",
    "http://192.168.1.10:3773",
    "http://localhost:3773",
    "https://127.0.0.2",
    "https://[::1]",
    "https://localhost",
    "https://name@server.example",
    "https://server.example/scient",
    "https://server.example/?path=abc",
  ])
    expect(phoneCallbackOrigin("BearerConnectionTarget", url)).toBeNull();
});

it("switches a withheld project explicitly and keeps ordinary project edits separate from account choice", () => {
  const a = ProjectId.make("a");
  const b = ProjectId.make("b");
  const connector = {
    availability: { type: "projects", projectIds: [a, ProjectId.make("deleted")] },
    withheldIn: [b],
  } as const;
  expect(projectChange(connector, [a, b], b, true)).toEqual({
    projectChoice: { projectId: b, chosen: true },
  });
  expect(projectChange(connector, [a, b], a, false)).toEqual({
    availability: { type: "projects", projectIds: [] },
  });
  expect(projectChange({ availability: connector.availability }, [a, b], b, true)).toEqual({
    availability: { type: "projects", projectIds: [a, b] },
  });
});

it("sends the person to the computer only for a sign-in the connector is waiting for", () => {
  const oauth = { type: "oauth", usesOwnClient: false } as const;
  const github = { type: "source-control", host: "github.com", account: "octo" } as const;
  const local = { signIn: { site: "https://notes.example", state: "needs-user" } };
  const needs = (
    connector: Pick<ConnectorSummary, "auth" | "status"> & { readonly local?: typeof local },
    callbackOrigin: string | null = null,
  ) =>
    needsComputerSignIn(
      connector as Pick<ConnectorSummary, "auth" | "status" | "local">,
      callbackOrigin,
    );

  // Signed in over SSH or plain HTTP: nothing to do, though the phone could not start a sign-in.
  expect(needs({ auth: oauth, status: "connected" })).toBe(false);
  expect(needs({ auth: oauth, status: "needs-auth" })).toBe(true);
  // The phone offers Sign in itself where the sign-in page can return to the computer.
  expect(needs({ auth: oauth, status: "needs-auth" }, "https://host.example")).toBe(false);
  expect(needs({ auth: github, status: "needs-credential" }, "https://host.example")).toBe(true);
  expect(needs({ auth: github, status: "connected" })).toBe(false);
  expect(needs({ auth: { type: "none" }, status: "connected", local })).toBe(true);
});
