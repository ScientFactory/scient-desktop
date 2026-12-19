import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";

import {
  ANTIGRAVITY_AUTH_BROWSER_MARKER,
  ANTIGRAVITY_AUTH_STDOUT_PREFIX,
  type AntigravityProfile,
  buildAntigravityAcpSpawnInput,
  makeAntigravityStderrHandler,
  prepareAntigravityProfile,
} from "./antigravityAuthSupport.ts";

const authorizationUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?response_type=code" +
  "&client_id=test-client&redirect_uri=http%3A%2F%2F127.0.0.1%3A46353%2F" +
  "&state=test-opaque-state&code_challenge=test-challenge&code_challenge_method=S256";
const encodeUnknownJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

// Scient runs Antigravity's paired ACP release with its harness, as well as the agy CLI.
describe("Antigravity release harness environment", () => {
  const profile: AntigravityProfile = {
    platform: "linux",
    geminiHome: "/t3/userdata/providers/antigravity/profile",
    acpDirectory: "/t3/userdata/providers/antigravity/profile/antigravity-acp",
    tokenPath: "/t3/userdata/providers/antigravity/profile/antigravity-acp/acp_token.json",
    browserCommand: "managed-browser-helper",
  };

  it("isolates the profile and harness after merging overrides without changing the base environment", () => {
    const baseEnv = {
      HOME: "/home/developer",
      PATH: "/usr/bin",
      TMPDIR: "/var/folders/xy/T/",
      GEMINI_API_KEY: "do-not-use-api-billing",
      google_api_key: "case-insensitive-api-key",
      GOOGLE_CLOUD_PROJECT: "do-not-use-project",
      GOOGLE_CLOUD_LOCATION: "do-not-use-location",
      GOOGLE_APPLICATION_CREDENTIALS: "/credentials.json",
      GOOGLE_CLOUD_QUOTA_PROJECT: "do-not-use-quota-project",
      GOOGLE_GENAI_USE_VERTEXAI: "true",
      AGY_ACP_CCPA_PROJECT: "do-not-use-consumer-project",
      AGY_ACP_ENABLE_OAUTH: "1",
      GEMINI_HOME: "/shared-gemini-home",
      gemini_home: "/alias-shared-home",
      AGY_ACP_FORCE_FILE_STORAGE: "0",
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "0",
      agy_cli_force_file_token_storage: "0",
      ANTIGRAVITY_HARNESS_PATH: "/wrong-version/harness",
      agy_cli_disable_auto_update: "0",
      BROWSER: "open-real-browser",
      browser: "another-real-browser",
      PYTHONUNBUFFERED: "0",
      ELECTRON_RUN_AS_NODE: "0",
      CHROME_CRASHPAD_PIPE_NAME: "\\\\.\\pipe\\crashpad_50144_ZUJNJELFHHXPBIRT",
      chrome_crashpad_pipe_name: "\\\\.\\pipe\\crashpad_stale_alias",
      CUSTOM_SETTING: "keep-this",
    };
    const original = { ...baseEnv };
    const spawn = buildAntigravityAcpSpawnInput({
      installation: { executablePath: "/release/acp", harnessPath: "/release/harness" },
      profile,
      cwd: "/project",
      baseEnv,
    });

    expect(baseEnv).toEqual(original);
    expect(spawn).toEqual({
      command: "/release/acp",
      args: ["--uid=", "--alsologtostderr"],
      cwd: "/project",
      extendEnv: false,
      env: {
        HOME: "/home/developer",
        PATH: "/usr/bin",
        TMPDIR: "/var/folders/xy/T/",
        CUSTOM_SETTING: "keep-this",
        SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        GEMINI_HOME: profile.geminiHome,
        AGY_ACP_FORCE_FILE_STORAGE: "1",
        ANTIGRAVITY_HARNESS_PATH: "/release/harness",
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        BROWSER: profile.browserCommand,
        PYTHONUNBUFFERED: "1",
        ELECTRON_RUN_AS_NODE: "1",
      },
    });
  });
});

describe("Antigravity stderr compatibility (Scient)", () => {
  it.effect.each([
    "I1022 11:04:37.910207 1865358 local_connection.py:551] harness stderr: Agent run failed: failed to handle call hook response: no pending hook for ID hook_request_2",
    "E1022 11:04:37.910207 1865358 server.py:5275] Failed to rebuild agent for session native-session; connection unrecoverable",
    "E1022 11:04:37.910207 1865358 server.py:5266] Agent connection lost for session native-session after rebuild retry",
  ])("retires the transport on a native harness failure: %s", (line) =>
    Effect.gen(function* () {
      const handleStderr = makeAntigravityStderrHandler();
      yield* handleStderr(line.slice(0, 70));
      const error = yield* handleStderr(`${line.slice(70)}\r\n`).pipe(Effect.flip);
      expect(error._tag).toBe("AcpTransportError");
      expect(error.message).not.toContain("native-session");
      expect(error.message).not.toContain("hook_request_2");
    }),
  );

  it.effect("ignores unrelated stderr and similar unrecognized markers", () =>
    Effect.gen(function* () {
      const urls: string[] = [];
      const handleStderr = makeAntigravityStderrHandler({
        onAuthorizationUrl: (url) => Effect.sync(() => void urls.push(url)),
      });
      yield* handleStderr(
        ` ${ANTIGRAVITY_AUTH_BROWSER_MARKER}${encodeUnknownJson(authorizationUrl)}\n`,
      );
      yield* handleStderr(` ${ANTIGRAVITY_AUTH_STDOUT_PREFIX}${authorizationUrl}\n`);
      yield* handleStderr(`native log ${authorizationUrl}\n`);
      expect(urls).toEqual([]);
    }),
  );

  it.effect("rejects malformed explicit markers without exposing their native contents", () =>
    Effect.gen(function* () {
      const invalidLines = [
        `${ANTIGRAVITY_AUTH_BROWSER_MARKER}${authorizationUrl}\n`,
        `${ANTIGRAVITY_AUTH_BROWSER_MARKER}${encodeUnknownJson("https://example.com/secret-code")}\n`,
        `${ANTIGRAVITY_AUTH_BROWSER_MARKER}{"secret-code":"not a URL"}\n`,
        `${ANTIGRAVITY_AUTH_STDOUT_PREFIX}https://example.com/secret-code\n`,
      ];
      for (const line of invalidLines) {
        const handleStderr = makeAntigravityStderrHandler({
          onAuthorizationUrl: () => Effect.die("An invalid marker must not reach its owner."),
        });
        const result = yield* handleStderr(line).pipe(Effect.result);
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isSuccess(result)) continue;
        expect(result.failure._tag).toBe("AcpTransportError");
        expect(encodeUnknownJson(result.failure)).not.toContain("secret-code");
        expect(encodeUnknownJson(result.failure)).not.toContain("test-opaque-state");
      }
    }),
  );

  it.effect("rejects oversized recognized markers with and without a terminating newline", () =>
    Effect.gen(function* () {
      const sensitive = `${authorizationUrl}&secret-code=${"x".repeat(17_000)}`;
      for (const prefix of [ANTIGRAVITY_AUTH_BROWSER_MARKER, ANTIGRAVITY_AUTH_STDOUT_PREFIX]) {
        for (const newline of ["", "\n"]) {
          const handleStderr = makeAntigravityStderrHandler({
            onAuthorizationUrl: () => Effect.die("An oversized marker must not reach its owner."),
          });
          yield* handleStderr(prefix.slice(0, 12));
          const result = yield* handleStderr(`${prefix.slice(12)}${sensitive}${newline}`).pipe(
            Effect.result,
          );
          expect(Result.isFailure(result)).toBe(true);
          if (Result.isSuccess(result)) continue;
          expect(result.failure).toMatchObject({
            _tag: "AcpTransportError",
            detail: "Antigravity sent a Google sign-in marker that is too large.",
          });
          expect(encodeUnknownJson(result.failure)).not.toContain("secret-code");
          expect(encodeUnknownJson(result.failure)).not.toContain("test-opaque-state");
        }
      }
    }),
  );

  it.effect(
    "discards oversized unrelated lines through their newline, then captures the next link",
    () =>
      Effect.gen(function* () {
        const urls: string[] = [];
        const handleStderr = makeAntigravityStderrHandler({
          onAuthorizationUrl: (url) => Effect.sync(() => void urls.push(url)),
        });
        yield* handleStderr("native-log".repeat(2_000));
        yield* handleStderr(
          `${ANTIGRAVITY_AUTH_BROWSER_MARKER}${encodeUnknownJson(authorizationUrl)}\n`,
        );
        expect(urls).toEqual([]);
        yield* handleStderr(
          `${ANTIGRAVITY_AUTH_BROWSER_MARKER}${encodeUnknownJson(authorizationUrl)}\n`,
        );
        expect(urls).toEqual([authorizationUrl]);
      }),
  );
});

it.layer(NodeServices.layer)("Antigravity profile plugin projection", (it) => {
  it.effect.skipIf(!symlinksSupported)(
    "projects only user plugin skills and drops a removed plugin's projection",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const userHome = path.join(temporaryDirectory, "home");
        const profileDirectory = path.join(temporaryDirectory, "profile");
        const sourcePlugin = path.join(userHome, ".gemini", "config", "plugins", "science");
        yield* fs.makeDirectory(path.join(sourcePlugin, "skills", "literature"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(sourcePlugin, "plugin.json"),
          encodeJson({ name: "science", version: "1.0.0" }),
        );
        yield* fs.writeFileString(path.join(sourcePlugin, "mcp_config.json"), "{}");
        yield* fs.writeFileString(path.join(sourcePlugin, "hooks.json"), "{}");

        yield* prepareAntigravityProfile({ profileDirectory, userHome });
        const projectedPlugin = path.join(profileDirectory, "config", "plugins", "science");
        expect(yield* fs.exists(path.join(projectedPlugin, "skills", "literature"))).toBe(true);
        expect(
          decodeJson(yield* fs.readFileString(path.join(projectedPlugin, "plugin.json"))),
        ).toEqual({ name: "science", version: "1.0.0" });
        // Only skill material is shared; the plugin's tools and hooks stay out of the profile.
        expect(yield* fs.exists(path.join(projectedPlugin, "mcp_config.json"))).toBe(false);
        expect(yield* fs.exists(path.join(projectedPlugin, "hooks.json"))).toBe(false);

        yield* fs.remove(sourcePlugin, { recursive: true });
        yield* prepareAntigravityProfile({ profileDirectory, userHome });
        expect(yield* fs.exists(projectedPlugin)).toBe(false);
      }),
  );
});
