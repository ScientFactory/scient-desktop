import { AccountId, defaultAccountControls } from "@t3tools/contracts/scient/accounts";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { PreviewTabId } from "@t3tools/contracts/preview";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import {
  PreviewAutomationBroker,
  type PreviewAutomationInvokeInput,
} from "../../mcp/PreviewAutomationBroker.ts";
import { BrowserTabNoteBoard, BrowserTabNotes } from "../../telemetry/BrowserTabNotes.ts";
import { fakeAccounts, website } from "../accounts/Accounts.testkit.ts";
import { AccountsService } from "../accounts/AccountsService.ts";
import { userRunInvocation } from "../accounts/checkAccounts.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { PAPERS_THREAD } from "../papers/paperAttempt.ts";
import { fetchFromPage } from "../papers/paperFetch.ts";
import { paperPageScript } from "../papers/paperPage.ts";
import type { SelfJob } from "./talkBridge.ts";

/** A simulated publisher behind a password and a phone challenge. No page script executes. */
export const paperSite = Effect.gen(function* () {
  const login = website();
  const password = login.secrets.password.value;
  const account = fakeAccounts({
    accounts: [
      {
        ...login,
        accountId: AccountId.make("acc_fixture_publisher"),
        secrets: { password: { source: { type: "scient" } } },
        controls: defaultAccountControls("website"),
        status: "ready",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    values: { password },
  });
  const { privateSignIns } = yield* account.service.signInAttempts;
  const shown = yield* Deferred.make<void>();
  const approved = yield* Deferred.make<void>();
  const url = "https://example.com/login";
  const tabId = PreviewTabId.make("paper-worker-tab");
  const profileId = DEFAULT_BROWSER_PROFILE_ID;
  const bytes = new TextEncoder().encode("%PDF-1.7 synthetic paper");
  let submitted = false;
  let passwords = 0;
  const downloadUrl = "blob:https://example.com/paper";
  let downloads = 0;
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>({ operation, input }: PreviewAutomationInvokeInput) =>
      Effect.gen(function* () {
        if (operation === "accountWaitForLoad" && account.handoffs.size) {
          yield* Deferred.succeed(shown, undefined);
          yield* Deferred.await(approved);
        }
        if (operation === "accountType" && (input as { text?: string }).text === password)
          passwords++;
        if (operation === "click" && passwords) submitted = true;
        if (operation === "evaluate") {
          const signedIn = yield* Deferred.isDone(approved);
          const { expression } = input as { expression: string };
          if (expression === paperPageScript)
            return {
              url,
              title: "Paper",
              status: 200,
              pdf: signedIn,
              pdfUrl: null,
              login: !signedIn,
              challenge: false,
              terms: false,
              institutionUrl: null,
              buy: false,
            } as A;
          if (expression === "window.__scientPaper")
            return (downloads ? downloadUrl : "working") as A;
          if (signedIn && expression.includes("window.__scientPaper")) {
            downloads++;
            return true as A;
          }
          return {
            origin: "https://example.com",
            username: submitted ? null : "#user",
            password: submitted ? null : "#password",
            otp: submitted && !signedIn ? "#code" : null,
            submit: "button",
            challenge: null,
            signedIn,
          } as A;
        }
        return {
          tabId,
          tabs: [{ tabId, url, profileId, ownedByCaller: true }],
          downloads: downloads ? [{ path: "in-memory-paper", url: downloadUrl }] : [],
        } as A;
      }),
  });
  const fetch = ({ threadId, runId }: SelfJob, projectId: ProjectId) =>
    fetchFromPage({
      url,
      profileId,
      caller: {
        kind: "paper",
        scope: { threadId, runId, projectId, unattended: true },
        requester: { threadId },
      },
      accept: (file) =>
        Effect.succeed(file === bytes ? ("the-paper" as const) : ("another-paper" as const)),
    }).pipe(
      Effect.provideService(AccountsService, account.service),
      Effect.provideService(PreviewAutomationBroker, broker),
      Effect.provideService(BrowserTabNotes, new BrowserTabNoteBoard()),
      Effect.provideService(
        FileSystem.FileSystem,
        FileSystem.makeNoop({ readFile: () => Effect.succeed(bytes) }),
      ),
      Effect.provideService(
        AgentInvocationContext,
        userRunInvocation(PAPERS_THREAD, EnvironmentId.make("fixture")),
      ),
    );
  return {
    privateSignIns,
    fetch,
    shown: Deferred.await(shown),
    approve: Deferred.succeed(approved, undefined),
    worker: PAPERS_THREAD,
    tabId,
    password,
    username: login.details.username,
    bytes,
    passwords: () => passwords,
    outcomes: () =>
      account.uses
        .filter((entry) => entry.action === "sign-in")
        .map((entry) => entry.signInOutcome),
    downloads: () => downloads,
  };
});
