import {
  AccountId,
  defaultAccountControls,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { PreviewTabId } from "@t3tools/contracts/preview";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { AccountsService } from "../accounts/AccountsService.ts";
import { fakeAccounts } from "../accounts/Accounts.testkit.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import {
  type BrowserTabNote,
  BrowserTabNoteBoard,
  BrowserTabNotes,
} from "../../telemetry/BrowserTabNotes.ts";
import { fetchFromPage } from "./paperFetch.ts";
import { paperPageScript, type PaperPage } from "./paperPage.ts";

const PDF = new TextEncoder().encode("%PDF-1.7 fixture");
const DOWNLOAD = "/downloads/paper.pdf";
const scope = { threadId: ThreadId.make("thread-fixture"), projectId: undefined, unattended: true };

/** A browser showing one page, whose in-page download lands as a file. */
const browser = (page: Partial<PaperPage>, opensAsDownload = false) => {
  const operations: string[] = [];
  let downloaded = opensAsDownload;
  const shown: PaperPage = {
    url: "https://journal.example.org/article/1",
    title: "Article",
    status: 200,
    pdf: false,
    pdfUrl: null,
    login: false,
    challenge: false,
    terms: false,
    institutionUrl: null,
    buy: false,
    ...page,
  };
  const answer = (operation: string, input: { readonly expression?: string }) => {
    if (operation === "open")
      return { tabId: "tab-1", downloads: opensAsDownload ? [{ path: DOWNLOAD }] : [] };
    if (operation === "status")
      return { defaultProfileId: "main", downloads: downloaded ? [{ path: DOWNLOAD }] : [] };
    if (operation !== "evaluate") return undefined;
    if (input.expression === paperPageScript) return shown;
    if (input.expression === "window.__scientPaper") return downloaded ? "saved" : "working";
    downloaded = true;
    return true;
  };
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: { readonly operation: string; readonly input: unknown }) =>
      Effect.sync(() => {
        operations.push(request.operation);
        return answer(request.operation, request.input as { expression?: string }) as A;
      }),
  });
  return { broker, operations };
};

const fetchWith = (
  page: Partial<PaperPage>,
  accounts: ReadonlyArray<AccountSummary> = [],
  url = "https://journal.example.org/article/1",
  options: Partial<
    Pick<Parameters<typeof fetchFromPage>[0], "accept" | "university" | "admitSignIn" | "passive">
  > = {},
  opensAsDownload = false,
) => {
  const { broker, operations } = browser({ url, ...page }, opensAsDownload);
  const board = new BrowserTabNoteBoard();
  const notes: BrowserTabNote[] = [];
  board.listen((note) => notes.push(note));
  return fetchFromPage({
    url,
    profileId: "main",
    caller: { kind: "paper", scope, requester: {} },
    accept: () => Effect.succeed("the-paper" as const),
    ...options,
  }).pipe(
    Effect.map((result) => ({ result, operations, notes })),
    Effect.provideService(PreviewAutomationBroker, broker),
    Effect.provideService(BrowserTabNotes, board),
    Effect.provideService(AccountsService, fakeAccounts({ accounts }).service),
    Effect.provideService(AgentInvocationContext, {
      ...scope,
      environmentId: EnvironmentId.make("env-fixture"),
      providerSessionId: "session-fixture",
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"] as const),
      issuedAt: 0,
    }),
    Effect.provide(
      FileSystem.layerNoop({
        readFile: (path) =>
          path === DOWNLOAD ? Effect.succeed(PDF) : Effect.die(`unexpected read of ${path}`),
      }),
    ),
  );
};

it.effect("stops at a sign-in it has no saved account for, and says so", () =>
  Effect.gen(function* () {
    const { result, operations, notes } = yield* fetchWith({ login: true });
    expect(result).toMatchObject({
      status: "needs-sign-in",
      reason: "sign-in",
      openUrl: "https://journal.example.org/article/1",
      profileId: "main",
    });
    expect(operations.at(-1)).toBe("close");
    // The tab says what opened it, and the check that stopped the paper is noted once, on its page.
    expect(notes).toEqual([
      { type: "opened-for", tabId: "tab-1", feature: "papers" },
      {
        type: "blocked",
        tabId: "tab-1",
        url: "https://journal.example.org/article/1",
        block: "sign_in",
        feature: "papers",
      },
    ]);
  }),
);

it.effect("notes no block for a check the fetch gets past", () =>
  Effect.gen(function* () {
    // A sale page whose publisher still serves the PDF at its usual address.
    const { result, notes } = yield* fetchWith(
      { buy: true },
      [],
      "https://journal.example.org/doi/10.1000/example",
    );
    expect(result).toMatchObject({ status: "saved" });
    expect(notes).toEqual([{ type: "opened-for", tabId: "tab-1", feature: "papers" }]);
  }),
);

it.effect("names a held saved sign-in, so the paper waits for the person to sign in", () =>
  Effect.gen(function* () {
    const held: AccountSummary = {
      accountId: AccountId.make("acc_journal01"),
      name: "Journal",
      details: { kind: "website", sites: ["journal.example.org"], username: "person" },
      secrets: { password: { source: { type: "scient" } } },
      controls: defaultAccountControls("website"),
      status: "ready",
      // An overnight attempt that found a slow page: no timer lifts the hold.
      signIn: { state: "failed", at: "2026-11-04T02:00:00.000Z", by: "action" },
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-04T02:00:00.000Z",
    };
    const { result } = yield* fetchWith({ login: true }, [held]);
    expect(result).toMatchObject({
      status: "needs-sign-in",
      reason: "sign-in",
      signInAccountId: held.accountId,
      signInBlock: "failed",
    });
  }),
);

it.effect("keeps the exact publisher check tab for the person", () =>
  Effect.gen(function* () {
    const job = yield* fetchWith({ challenge: true }).pipe(Effect.forkChild);
    yield* TestClock.adjust("25 seconds");
    const { result, operations } = yield* Fiber.join(job);
    expect(result).toMatchObject({
      status: "blocked",
      reason: "bot-check",
      tabId: "tab-1",
      profileId: "main",
    });
    expect(operations).not.toContain("close");
  }),
);

it.effect("keeps the institutional consent form without downloading or submitting it", () =>
  Effect.gen(function* () {
    const { result, operations } = yield* fetchWith({
      url: "https://ai.nejm.org/action/authenticateSharedSP",
      terms: true,
      pdfUrl: "https://ai.nejm.org/doi/pdf/10.1056/example",
      login: true,
    });
    expect(result).toMatchObject({
      status: "blocked",
      reason: "terms",
      tabId: PreviewTabId.make("tab-1"),
      profileId: "main",
    });
    expect(operations).toEqual(["open", "accountWaitForLoad", "evaluate"]);
  }),
);

it.effect("a preview cannot be saved as a complete paper", () =>
  Effect.gen(function* () {
    const job = yield* fetchWith({ pdf: true }, [], undefined, {
      accept: () => Effect.succeed("preview" as const),
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    const { result } = yield* Fiber.join(job);
    expect(result).toMatchObject({ status: "no-access", reason: "preview" });
  }),
);

it.effect(
  "a university password prompt with no saved secret is distinct from a publisher login",
  () =>
    Effect.gen(function* () {
      const university = {
        accountId: AccountId.make("acc_without_password"),
        details: {
          kind: "website",
          sites: ["example.edu"],
          proxyUrl: "https://example.edu/login?url={url}",
        },
        secrets: {},
        controls: defaultAccountControls("website"),
        name: "Example University",
        status: "ready",
        createdAt: "2026-11-04T02:00:00.000Z",
        updatedAt: "2026-11-04T02:00:00.000Z",
      } satisfies AccountSummary;
      let attempts = 0;
      const options = { university, admitSignIn: Effect.sync(() => ++attempts === 1) };
      const idp = yield* fetchWith(
        { login: true },
        [university],
        "https://example.edu/login",
        options,
      );
      expect(idp.result).toMatchObject({
        reason: "sign-in",
        universityPrompt: university.accountId,
      });
      const journal = yield* fetchWith({ login: true }, [university], undefined, { university });
      expect(journal.result).not.toHaveProperty("universityPrompt");
      const held = yield* fetchWith({ login: true }, [university], undefined, options);
      expect(held.result).toMatchObject({ reason: "sign-in" });
      expect(attempts).toBe(2);
      const passive = {
        university,
        admitSignIn: Effect.die("never try another login"),
        passive: true,
      };
      const again = yield* fetchWith(
        { login: true },
        [university],
        "https://example.edu/login",
        passive,
      );
      expect(again.result).toMatchObject({ universityPrompt: university.accountId });
      const publisher = yield* fetchWith({ login: true }, [university], undefined, passive);
      expect(publisher.result).not.toHaveProperty("universityPrompt");
    }),
);

it.effect("a connection lost after the page opened is no verdict on the paper", () =>
  Effect.gen(function* () {
    const errorPage = { url: "chrome-error://chromewebdata/", title: "idp.example.edu" };
    // regression: a reset at the university's sign-in read as a paper without a PDF, for good.
    const lost = yield* fetchWith({ ...errorPage, status: 0 });
    expect(lost.result).toMatchObject({ status: "no-access", reason: "unavailable" });
    expect(lost.operations.at(-1)).toBe("close");
    expect(lost.notes).toEqual([{ type: "opened-for", tabId: "tab-1", feature: "papers" }]);
    // The site answered: nothing to wait for.
    const missing = yield* fetchWith({ ...errorPage, status: 404 });
    expect(missing.result).toMatchObject({ status: "no-access", reason: "unclear" });
  }),
);

it.effect("keeps the PDF an address sends as a file instead of a page", () =>
  Effect.gen(function* () {
    const blank = { url: "about:blank", title: "", status: 0 };
    const address = "https://journal.example.org/files/1";
    const open = (verdict: "the-paper" | "preview") =>
      Effect.gen(function* () {
        const accept = () => Effect.succeed(verdict);
        const job = yield* fetchWith(blank, [], address, { accept }, true).pipe(Effect.forkChild);
        yield* TestClock.adjust("5 seconds");
        return yield* Fiber.join(job);
      });
    // regression: the finished file counted as one from before, so the blank tab decided.
    expect((yield* open("the-paper")).result).toEqual({ status: "saved", bytes: PDF });
    expect((yield* open("preview")).result).toMatchObject({ reason: "preview" });
  }),
);

it.effect("a publisher's own login on OpenAthens' managed proxy doesn't hold the university", () =>
  Effect.gen(function* () {
    const university = {
      accountId: AccountId.make("acc_openathens"),
      details: {
        kind: "website",
        sites: ["example.edu"],
        institution: {
          name: "Example University",
          entityId: "https://idp.example.edu/openathens",
          domain: "example.edu",
        },
      },
      secrets: {},
      controls: defaultAccountControls("website"),
      name: "Example University",
      status: "ready",
      createdAt: "2026-11-04T02:00:00.000Z",
      updatedAt: "2026-11-04T02:00:00.000Z",
    } satisfies AccountSummary;
    const at = (url: string) => fetchWith({ login: true }, [university], url, { university });
    const publisher = yield* at("https://www-journal-org.eu1.proxy.openathens.net/article/1");
    expect(publisher.result).toMatchObject({ reason: "sign-in" });
    expect(publisher.result).not.toHaveProperty("universityPrompt");
    const own = yield* at("https://login.openathens.net/auth/example.edu");
    expect(own.result).toMatchObject({ universityPrompt: university.accountId });
  }),
);

/** One file a tab received, and when it finished. */
interface Landed {
  readonly path: string;
  readonly at: number;
  readonly holds: string;
}

/**
 * Opens an address that sends files instead of a page, or a page whose own copy of the PDF fails,
 * so its address is opened. What each file is, is the word in it.
 */
const fetchFiles = Effect.fn(function* (
  files: ReadonlyArray<Landed>,
  shows: "nothing" | "article" | "copy" | "failed-download" = "nothing",
) {
  const url = "https://journal.example.org/files/1";
  const asked: Array<readonly [string, boolean]> = [];
  let copied: string | undefined;
  const urlOf = (path: string) =>
    shows === "copy" && path.endsWith("/main.pdf")
      ? "blob:https://journal.example.org/requested"
      : `https://files.example.org${path}`;
  // The browser says so when a file takes longer than an open waits.
  const slow = files.find(({ at }) => at > 10_000);
  const holds = (path: string) => files.find((file) => file.path === path)!.holds;
  const openedAt = yield* Clock.currentTimeMillis;
  const landed = Effect.gen(function* () {
    const elapsed = (yield* Clock.currentTimeMillis) - openedAt;
    return files.filter(({ at }) => at <= elapsed).map(({ path }) => ({ path, url: urlOf(path) }));
  });
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: { readonly operation: string; readonly input: unknown }) =>
      Effect.gen(function* () {
        const downloads = yield* landed;
        const elapsed = (yield* Clock.currentTimeMillis) - openedAt;
        const { expression } = request.input as { expression?: string };
        const answer = (): unknown => {
          if (request.operation === "open")
            return {
              tabId: "tab-1",
              downloads,
              ...(slow && { download: { state: "downloading", url: urlOf(slow.path) } }),
              ...(shows === "failed-download" && {
                download: { state: "downloading", url: urlOf("/failed") },
              }),
            };
          if (request.operation === "status")
            return {
              defaultProfileId: "main",
              downloads,
              ...(shows === "failed-download" && { downloadsPending: elapsed < 2_000 }),
            };
          if (request.operation !== "evaluate") return undefined;
          if (expression === paperPageScript)
            return {
              url: shows === "nothing" ? "about:blank" : url,
              title: "",
              status: 200,
              pdf: false,
              pdfUrl: shows === "nothing" ? null : "https://journal.example.org/files/1.pdf",
              login: false,
              challenge: false,
              terms: false,
              institutionUrl: null,
              buy: false,
            } satisfies PaperPage;
          if (expression === "window.__scientPaper") {
            if (shows === "copy" && elapsed < 3000) return "working";
            return copied;
          }
          copied = shows === "copy" ? urlOf("/downloads/main.pdf") : "failed";
          return true;
        };
        return answer() as A;
      }),
  });
  const job = yield* fetchFromPage({
    url,
    profileId: "main",
    caller: { kind: "paper", scope, requester: {} },
    accept: (bytes, amongOthers) =>
      Effect.sync(() => {
        const text = new TextDecoder().decode(bytes);
        asked.push([text.slice(6), amongOthers]);
        if (text.includes("supplement")) return "supplement";
        if (text.includes("short")) return "preview";
        return text.includes("scan") && amongOthers ? "another-paper" : "the-paper";
      }),
  }).pipe(
    Effect.provideService(PreviewAutomationBroker, broker),
    Effect.provideService(BrowserTabNotes, new BrowserTabNoteBoard()),
    Effect.provideService(AccountsService, fakeAccounts({ accounts: [] }).service),
    Effect.provideService(AgentInvocationContext, {
      ...scope,
      environmentId: EnvironmentId.make("env-fixture"),
      providerSessionId: "session-fixture",
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"] as const),
      issuedAt: 0,
    }),
    Effect.provide(
      FileSystem.layerNoop({
        readFile: (path) => Effect.succeed(new TextEncoder().encode(holds(path))),
      }),
    ),
    Effect.forkChild,
  );
  yield* TestClock.adjust("2 minutes");
  const result = yield* Fiber.join(job);
  const saved = result.status === "saved" ? new TextDecoder().decode(result.bytes) : undefined;
  return { saved, result, asked };
});
const pdf = (holds: string) => `%PDF- ${holds}`;

it.effect("finds the paper among several files an address sends at once", () =>
  Effect.gen(function* () {
    const table = { path: "/downloads/data.csv", at: 0, holds: "a,b" };
    const supplement = { path: "/downloads/s1.pdf", at: 0, holds: pdf("supplement") };
    const short = { path: "/downloads/s2.pdf", at: 0, holds: pdf("short") };
    const article = { path: "/downloads/main.pdf", at: 0, holds: pdf("article") };
    for (const first of [table, supplement, short]) {
      // regression: the first file decided, and the paper beside it was lost.
      expect((yield* fetchFiles([first, article])).saved, first.path).toBe(article.holds);
      expect((yield* fetchFiles([article, first])).saved, first.path).toBe(article.holds);
      // The article is the larger file and often finishes after the others.
      const later = yield* fetchFiles([first, { ...article, at: 2_000 }]);
      expect(later.saved, first.path).toBe(article.holds);
      const slow = yield* fetchFiles([first, { ...article, at: 40_000 }]);
      expect(slow.saved, first.path).toBe(article.holds);
      expect((yield* fetchFiles([first])).result).toMatchObject({
        status: "no-access",
        reason: first === short ? "preview" : "unclear",
      });
    }
  }),
);

it.effect("never guesses which of several files is the paper", () =>
  Effect.gen(function* () {
    const table = { path: "/downloads/data.csv", at: 0, holds: "a,b" };
    const scan = { path: "/downloads/scan.pdf", at: 0, holds: pdf("scan") };
    // Alone, an unreadable scan is what the address was asked for.
    expect((yield* fetchFiles([scan])).saved).toBe(scan.holds);
    // Beside another file, its own text has to name the paper.
    const among = yield* fetchFiles([table, scan]);
    expect(among.asked).toEqual([["scan", true]]);
    expect(among.saved).toBeUndefined();
    expect((yield* fetchFiles([table, { ...scan, at: 2_000 }])).saved).toBeUndefined();
    // A scan that lands while the file asked for is still on its way is another file.
    const article40 = { path: "/downloads/late.pdf", at: 40_000, holds: pdf("article") };
    expect((yield* fetchFiles([scan, article40])).saved).toBe(article40.holds);
    // Two different files that both name the paper: an article and its correction, say.
    const article = { path: "/downloads/main.pdf", at: 0, holds: pdf("article") };
    const correction = { path: "/downloads/fix.pdf", at: 0, holds: pdf("correction") };
    expect((yield* fetchFiles([article, correction])).saved).toBeUndefined();
    // A correction can also arrive while the requested article is still downloading.
    expect((yield* fetchFiles([correction, article40])).saved).toBeUndefined();
    // The same file twice is one answer.
    expect((yield* fetchFiles([article, { ...article, path: "/downloads/2.pdf" }])).saved).toBe(
      article.holds,
    );
  }),
);

it.effect("keeps a verified article when the other download ends without a file", () =>
  Effect.gen(function* () {
    const article = { path: "/downloads/main.pdf", at: 0, holds: pdf("article") };
    expect((yield* fetchFiles([article], "failed-download")).saved).toBe(article.holds);
    expect(
      (yield* fetchFiles([{ ...article, holds: pdf("scan") }], "failed-download")).saved,
    ).toBeUndefined();
  }),
);

it.effect("a page clicking its download link does not mean the server has the file", () =>
  Effect.gen(function* () {
    const correction = { path: "/downloads/fix.pdf", at: 1000, holds: pdf("correction") };
    const article = { path: "/downloads/main.pdf", at: 3500, holds: pdf("article") };
    expect((yield* fetchFiles([correction, article], "copy")).saved).toBeUndefined();
  }),
);

it.effect("waits for the file an address sends after the page's own copy failed", () =>
  Effect.gen(function* () {
    // regression: a download leaves the page in place, whose failed copy ended the wait at once.
    const slow = { path: "/downloads/main.pdf", at: 5_000, holds: pdf("article") };
    expect((yield* fetchFiles([slow], "article")).saved).toBe(slow.holds);
  }),
);
