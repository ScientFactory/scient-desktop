import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { PrimaryConnectionTarget, type PreparedConnection } from "../connection/model.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import { saveEnvironmentOfficeFile } from "./scientProjectHttp.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: "wss://environment.example.test/ws",
  httpAuthorization: null,
  target: TARGET,
};

const revision = (digit: string) => `sha256:${digit.repeat(64)}`;

const failedSave = (answer: () => Promise<Response>) =>
  saveEnvironmentOfficeFile({
    prepared: PREPARED,
    cwd: "/work/project",
    relativePath: "data.xlsx",
    expectedRevision: revision("a"),
    mutationId: "save-1",
    bytes: new Uint8Array([1]),
  }).pipe(Effect.provide(layerRemoteHttpClient(answer satisfies typeof fetch)), Effect.flip);

describe("saving an Office file", () => {
  it.effect("tells a changed file, with its revision, from one that needs recovery", () =>
    Effect.gen(function* () {
      const conflict = {
        _tag: "OfficeSaveError",
        message: "The file changed outside this editor.",
        mutationId: "save-1",
        failure: "revision_conflict",
        currentRevision: revision("b"),
      };
      const recovery = {
        _tag: "OfficeSaveError",
        message: "Check File versions before continuing.",
        mutationId: "save-1",
        failure: "recovery_required",
        publicationOutcome: "retained-attention",
        recoveryId: "recovery-1",
        retainedPaths: ["data.xlsx"],
      };
      for (const body of [conflict, recovery])
        expect(yield* failedSave(async () => Response.json(body, { status: 409 }))).toMatchObject(
          body,
        );
    }),
  );

  it.effect("keeps a save without an answer apart from a refused one", () =>
    Effect.gen(function* () {
      const lost = yield* failedSave(async () => {
        throw new TypeError("connection lost");
      });
      expect(lost._tag).toBe("RemoteEnvironmentAuthFetchError");
    }),
  );
});
