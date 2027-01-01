import { it } from "@effect/vitest";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts/speech";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "./CloudSpeech.ts";
import * as LegacySpeechKeys from "./LegacySpeechKeys.ts";
import { AccountsService } from "../scient/accounts/AccountsService.ts";
import { makeHarness } from "../scient/accounts/Accounts.testkit.ts";

it.effect.each(["remove", "replace"] as const)(
  "blocks an Accounts-backed upload when Set Key will %s the key during catalog lookup",
  (change) =>
    Effect.gen(function* () {
      const { service: accounts } = yield* makeHarness();
      const resolveSpeechKey = vi.fn(accounts.resolveSpeechKey);
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(LegacySpeechKeys.layer),
            Layer.provide(Layer.succeed(AccountsService, { ...accounts, resolveSpeechKey })),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(
              ServerSettings.ServerSettingsService.layerTest({
                cloudSpeechCredentials: { openrouter: "synthetic-old-key" },
              }),
            ),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
          ),
        ),
      );
      expect((yield* service.configured()).openrouter).toBe(true);
      expect(resolveSpeechKey).not.toHaveBeenCalled();
      expect((yield* accounts.snapshot).accounts).toHaveLength(0);
      const catalogStarted = Promise.withResolvers<void>();
      const catalog = Promise.withResolvers<Response>();
      const uploads = vi.fn<(_init: RequestInit | undefined) => Response>(() =>
        Response.json({ text: "uploaded" }),
      );
      const upstream: typeof fetch = async (input, init) => {
        if (new URL(String(input)).pathname.endsWith("/models")) {
          catalogStarted.resolve();
          return catalog.promise;
        }
        return uploads(init);
      };
      const transcribe = service
        .transcribe(
          "openrouter",
          new Uint8Array(4),
          DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          "acme/voice",
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      const job = yield* transcribe.pipe(Effect.forkChild);
      yield* Effect.promise(() => catalogStarted.promise);
      const before = (yield* accounts.snapshot).accounts;
      expect(before).toHaveLength(1);
      resolveSpeechKey.mockClear();
      expect((yield* service.configured()).openrouter).toBe(true);
      expect(resolveSpeechKey).not.toHaveBeenCalled();
      yield* service.setKey(
        "openrouter",
        change === "replace" ? Redacted.make("synthetic-new-key") : null,
      );
      catalog.resolve(Response.json({ data: [{ id: "acme/voice" }] }));
      expect(Exit.findErrorOption(yield* Fiber.await(job))).toMatchObject({
        value: { reason: change === "replace" ? "key-changed" : "missing-key" },
      });
      expect(uploads).not.toHaveBeenCalled();
      if (change === "replace") {
        expect((yield* accounts.snapshot).accounts.map(({ accountId }) => accountId)).toEqual(
          before.map(({ accountId }) => accountId),
        );
        expect(yield* transcribe).toBe("uploaded");
        expect(new Headers(uploads.mock.lastCall?.[0]?.headers).get("authorization")).toBe(
          "Bearer synthetic-new-key",
        );
      } else {
        expect((yield* service.configured()).openrouter).toBe(false);
        expect(yield* Effect.flip(transcribe)).toMatchObject({ reason: "missing-key" });
      }
    }),
);
