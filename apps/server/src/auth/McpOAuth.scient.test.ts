import { expect, it } from "@effect/vitest";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as McpOAuth from "./McpOAuth.ts";

const capabilitiesOf = (access: AuthMcpClientAccess, peerLink: boolean) =>
  Effect.gen(function* () {
    const authenticator = yield* McpHttpServer.McpClientAuthenticator;
    const scope = yield* authenticator.authenticate(
      HttpServerRequest.fromWeb(new Request("http://127.0.0.1:3773/mcp")),
    );
    return [...(scope?.capabilities ?? [])].toSorted();
  }).pipe(
    Effect.provide(
      McpOAuth.layerMcpClientAuthenticator.pipe(
        Layer.provide(
          Layer.mock(EnvironmentAuth.EnvironmentAuth)({
            authenticateMcpClient: () =>
              Effect.succeed({
                sessionId: AuthSessionId.make("session-client"),
                label: "Desk",
                access,
                peerLink,
              }),
          }),
        ),
        Layer.provide(
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-here")),
          }),
        ),
        Layer.provide(ManagedPolicy.layerTest()),
      ),
    ),
  );

it.effect.each([
  [
    "a full-access link",
    "full-access",
    true,
    ["issues", "orchestration", "pull-requests", "whatsapp", "worktree"],
  ],
  [
    "a link below full access",
    "auto",
    true,
    ["issues", "orchestration", "pull-requests", "worktree"],
  ],
  [
    "a full-access outside agent",
    "full-access",
    false,
    ["issues", "orchestration", "pull-requests", "sources:read", "sources:write", "worktree"],
  ],
] as const)("grants %s the grants its access allows", ([, access, peerLink, expected]) =>
  capabilitiesOf(access, peerLink).pipe(Effect.map((granted) => expect(granted).toEqual(expected))),
);
