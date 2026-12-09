import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { CodexSignInConnection } from "../scient/voice/CodexChatGptDictation.ts";
import { checkChatGptSignIn } from "./chatgpt.ts";

it.effect(
  "reports ChatGPT sign-in without refreshing credentials or returning account details",
  () =>
    Effect.gen(function* () {
      for (const [account, expected] of [
        [{ type: "chatgpt", email: "synthetic@example.invalid", planType: "plus" }, true],
        [{ type: "apiKey" }, false],
        [null, false],
      ] as const) {
        const connection: CodexSignInConnection = {
          version: undefined,
          client: {
            request: ((method: string, input: unknown) => {
              expect(method).toBe("account/read");
              expect(input).toEqual({ refreshToken: false });
              return Effect.succeed({ account });
            }) as CodexSignInConnection["client"]["request"],
          },
        };
        expect(yield* checkChatGptSignIn(Effect.succeed(connection))).toBe(expected);
      }
      expect(yield* checkChatGptSignIn(Effect.fail("unavailable"))).toBeNull();
    }),
);
