import { expect, it } from "@effect/vitest";
import { AccountId } from "@t3tools/contracts/scient/accounts";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewAutomationUnavailableError } from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import {
  PreviewAutomationBroker,
  type PreviewAutomationInvokeInput,
} from "../../../mcp/PreviewAutomationBroker.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
import { AccountsService } from "../AccountsService.ts";
import { historyHeld, holdTypedCodes } from "./privateHistory.ts";

it.effect(
  "keeps private history, the reveal and the later code cleanup in the original store",
  () =>
    Effect.gen(function* () {
      const { service } = fakeAccounts();
      const tabId = "private-tab";
      const threadId = ThreadId.make("thread");
      const environmentId = EnvironmentId.make("host");
      const persistent = { profileId: "work", scientPersistentKey: 'task:["daily","work"]' };
      const typed = {
        invocation: {
          threadId,
          environmentId,
          providerSessionId: "session",
          providerInstanceId: ProviderInstanceId.make("codex"),
          issuedAt: 0,
          capabilities: new Set(["preview", "accounts"] as const),
        },
        accountId: AccountId.make("acc_synthetic"),
        accountName: "Synthetic",
        entries: [1],
        documents: ["first"],
        codes: [
          {
            origin: "https://example.test",
            selector: "#code",
            expected: "synthetic",
            absent: true as const,
          },
        ],
        persistent,
      };
      let reachable = false;
      const calls: PreviewAutomationInvokeInput[] = [];
      const invoke = <A>(request: PreviewAutomationInvokeInput) =>
        Effect.gen(function* () {
          calls.push(request);
          if (request.operation !== "accountHistory") return { tabId } as A;
          if (!reachable)
            return yield* new PreviewAutomationUnavailableError({
              capability: "preview",
              threadId,
              environmentId,
            });
          const marked = !("clean" in (request.input as object));
          return { entry: 1, document: "first", private: marked, marked } as A;
        });
      const layer = Layer.merge(
        Layer.succeed(AccountsService, {
          ...service,
          setHandoff: (_entry, reveal) => reveal ?? Effect.void,
        }),
        Layer.mock(PreviewAutomationBroker)({ invoke }),
      );
      expect(yield* holdTypedCodes(tabId, typed, 60_000).pipe(Effect.provide(layer))).toBe(false);
      expect(yield* historyHeld(tabId).pipe(Effect.provide(layer))).toBe(true);
      expect(calls.some((call) => call.operation === "accountType")).toBe(false);
      expect(calls.find((call) => call.operation === "open")?.input).toMatchObject({
        ...persistent,
        tabId,
        reuseExistingTab: true,
      });
      reachable = true;
      yield* TestClock.adjust("2 seconds");
      expect(calls.find((call) => call.operation === "accountType")?.input).toMatchObject({
        clear: true,
        text: "",
      });
      expect(yield* historyHeld(tabId).pipe(Effect.provide(layer))).toBe(false);
      for (const call of calls) {
        expect(call.tabId).toBe(tabId);
        expect(call.input).toMatchObject({ scientPersistentKey: persistent.scientPersistentKey });
      }
    }),
);
