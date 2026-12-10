import { OverleafFilesystemError } from "../../../scient/overleaf/overleafHostPaths.ts";
/**
 * The Overleaf tools against a fake service, where real Git is not the point:
 * what an editor that could not save says, errors as fixed categories, and the token
 * flow through a secretRef. The real service runs in handlers.git.test.ts.
 */
import {
  EnvironmentId,
  ProviderInstanceId,
  SecretRef,
  SecretRequestError,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import {
  OverleafConnectionNotReadyError,
  OverleafOperationActiveError,
} from "../../../scient/overleaf/OverleafCoordinator.ts";
import { OverleafGitError } from "../../../scient/overleaf/OverleafGitExecutor.ts";
import { OverleafRepositoryError } from "../../../scient/overleaf/OverleafRepository.ts";
import {
  OverleafEditorUnsavedError,
  OverleafSync,
  OverleafSyncRefusedError,
  type OverleafSyncShape,
} from "../../../scient/overleaf/OverleafSync.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { workspaceResolverForTest } from "../../../scient/projectScope/WorkspaceBindingTestUtils.ts";
import { SecretRequests } from "../../../secrets/SecretRequests.ts";
import {
  overleafConnectForInvocation,
  overleafKeptCopiesForInvocation,
  overleafPreviewForInvocation,
  overleafManageForInvocation,
  overleafSyncForInvocation,
  overleafTokenForInvocation,
} from "./handlers.ts";
import { ScientOverleafToolError, ScientOverleafToolkit } from "./tools.ts";

const ENVIRONMENT = EnvironmentId.make("environment-overleaf-tools");
const THREAD = ThreadId.make("thread-overleaf-tools");
const SECRET = "olp_super-secret-token-value";

const invocation = AgentInvocationContext.AgentInvocationContext.of({
  providerSessionId: "overleaf-tools",
  providerInstanceId: ProviderInstanceId.make("codex"),
  environmentId: ENVIRONMENT,
  threadId: THREAD,
  issuedAt: 1,
  capabilities: new Set(["documents:build"]),
  // The admitted workspace the dispatcher hands to workspace operations.
  workspace: {
    binding: {
      environmentId: ENVIRONMENT,
      hostProjectId: "project-1",
      trustState: "verified",
      supersededBy: null,
    },
  } as never,
});

const summary = {
  connectionId: "c-1",
  checkoutRoot: "/projects/main",
  folder: "paper",
  projectId: "0123456789abcdef01234567",
  branch: "master" as const,
  state: "active" as const,
  completedSyncCount: 1,
  createdAt: "2026-10-24T00:00:00.000Z",
  updatedAt: "2026-10-24T00:00:00.000Z",
  linkedHere: true,
};

const emptyReview = () => ({
  reviewId: "r",
  digest: "d",
  remoteTree: "b".repeat(40),
  upToDate: false,
  needsDecision: false,
  incoming: [],
  outgoing: [],
  conflicts: [],
  warnings: [],
  unresolvedMarkers: [],
  heldWithMarked: [],
  released: [],
  collisions: [],
  selectedAdditions: [],
  additions: [],
  localOnly: [],
});

/**
 * Fills what the service always reports and these tests don't vary: a sync that
 * neither retried nor first settled an interrupted sync, unless a test says so.
 */
const withProgress = (name: string, result: unknown) => {
  const value = result as { readonly _tag?: string };
  if (name === "sync" && value._tag !== "duplicate")
    return { retried: false, settled: null, ...value };
  if (name === "preview" && value._tag === "review") return { settled: null, ...value };
  return result;
};

/** A service whose every operation not given fails the test. */
const fakeOverleaf = (overrides: Partial<OverleafSyncShape>): OverleafSyncShape =>
  new Proxy({ list: () => Effect.succeed([summary]), ...overrides } as OverleafSyncShape, {
    get: (target, name: string) => {
      if (!(name in target)) return () => Effect.die(new Error(`unexpected OverleafSync.${name}`));
      const operation = target[name as keyof OverleafSyncShape];
      return typeof operation === "function"
        ? (...args: ReadonlyArray<unknown>) =>
            Effect.map(
              (operation as (...input: ReadonlyArray<unknown>) => Effect.Effect<unknown>)(...args),
              (result) => withProgress(name, result),
            )
        : operation;
    },
  });

const provide =
  (overleaf: OverleafSyncShape) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(AgentInvocationContext.AgentInvocationContext, invocation),
      Effect.provideService(OverleafSync, overleaf),
    );

const encodeToken = Schema.encodeSync(
  Schema.fromJsonString(ScientOverleafToolkit.tools.scient_overleaf_token.successSchema),
);
const encodeError = Schema.encodeSync(
  Schema.fromJsonString(ScientOverleafToolkit.tools.scient_overleaf_token.failureSchema),
);

describe("Overleaf tool handlers", () => {
  it.effect(
    "an editor the service could not save is named, with the window that did not answer",
    () =>
      Effect.gen(function* () {
        // The service saves the folder's open editors before any operation that may
        // write it; the tool only says what stopped it.
        const unsaved = new OverleafEditorUnsavedError({
          failures: [
            { path: "paper/main.tex", reason: "unconverted-input" },
            { path: "paper/intro.tex", reason: "save-failed" },
          ],
          unanswered: [{ window: "window-2", reason: "timeout" }],
        });
        const overleaf = fakeOverleaf({
          sync: () => Effect.fail(unsaved) as never,
          restoreKept: () => Effect.fail(unsaved) as never,
          preview: () => Effect.fail(unsaved) as never,
          recover: () => Effect.fail(unsaved) as never,
          keptCopies: () => Effect.succeed([]),
        });
        const calls: ReadonlyArray<
          Effect.Effect<
            unknown,
            ScientOverleafToolError,
            AgentInvocationContext.AgentInvocationContext | OverleafSync
          >
        > = [
          overleafSyncForInvocation({ connectionId: "c-1" }),
          overleafKeptCopiesForInvocation({
            connectionId: "c-1",
            restore: { applyId: "a", kept: "k", keptRevision: "r", currentRevision: null },
          }),
          overleafPreviewForInvocation({ connectionId: "c-1" }),
          overleafManageForInvocation({ connectionId: "c-1", action: "recover" }),
        ];
        for (const call of calls) {
          const failed = yield* Effect.flip(Effect.asVoid(call).pipe(provide(overleaf)));
          expect(failed).toMatchObject({
            code: "editor-save-failed",
            paths: ["paper/main.tex", "paper/intro.tex"],
          });
          // The agent learns which file failed and why, and which window did not answer.
          expect(failed.message).toContain("paper/main.tex (unconverted-input)");
          expect(failed.message).toContain("window window-2 (timeout)");
          expect(failed.message).toContain("Nothing was changed.");
        }
        // Connecting still links; only its first-sync preview is left out, and says why.
        const connected = yield* overleafConnectForInvocation({
          project: "0123456789abcdef01234567",
          mode: "new-folder",
          folder: "paper",
        }).pipe(
          provide(
            fakeOverleaf({
              connect: () =>
                Effect.succeed({
                  _tag: "connected",
                  connection: summary,
                  reconnected: false,
                }) as never,
              preview: () => Effect.fail(unsaved) as never,
            }),
          ),
        );
        expect(connected.firstSync).toBeNull();
        expect(
          connected.lines.some((line) => line.startsWith("The first sync could not be previewed")),
        ).toBe(true);
      }),
  );

  it.effect("maps failures to fixed categories, never Git's text", () =>
    Effect.gen(function* () {
      const failWith = (error: { readonly _tag: string; readonly message: string }) =>
        Effect.flip(
          overleafSyncForInvocation({ connectionId: "c-1" }).pipe(
            provide(fakeOverleaf({ sync: () => Effect.fail(error) as never })),
          ),
        );
      const gitDetail = `fatal: Authentication failed for 'https://git:${SECRET}@git.overleaf.com/x'`;
      const cases: ReadonlyArray<
        readonly [{ readonly _tag: string; readonly message: string }, string]
      > = [
        [
          new OverleafGitError({ reason: "non-zero-exit", exitCode: 128, detail: gitDetail }),
          "overleaf-access-denied",
        ],
        [
          new OverleafGitError({ reason: "timeout", exitCode: null, detail: gitDetail }),
          "overleaf-unreachable",
        ],
        [
          new OverleafGitError({
            reason: "non-zero-exit",
            exitCode: 128,
            detail: `fatal: repository not found ${SECRET}`,
          }),
          "overleaf-project-not-found",
        ],
        [
          new OverleafGitError({ reason: "git-too-old", exitCode: null, detail: gitDetail }),
          "git-unavailable",
        ],
        [
          new OverleafGitError({
            reason: "non-zero-exit",
            exitCode: 1,
            detail: `fatal: odd ${SECRET}`,
          }),
          "failed",
        ],
        [new OverleafRepositoryError({ reason: "unreadable-output", detail: SECRET }), "failed"],
        [new OverleafOperationActiveError({ connectionId: "c-1" }), "operation-active"],
        [
          new OverleafConnectionNotReadyError({ connectionId: "c-1", reason: "recovery-required" }),
          "recovery-required",
        ],
        [new OverleafSyncRefusedError({ reason: "token-missing" }), "token-missing"],
        [
          new OverleafFilesystemError({ reason: "online-only-file", path: "/private/path" }),
          "retention-unavailable",
        ],
        [new OverleafSyncRefusedError({ reason: "access-denied" }), "overleaf-access-denied"],
        [new OverleafSyncRefusedError({ reason: "unreachable" }), "overleaf-unreachable"],
        [new OverleafSyncRefusedError({ reason: "git-failed" }), "failed"],
        [
          new OverleafConnectionNotReadyError({ connectionId: "c-1", reason: "authority-changed" }),
          "connection-changed",
        ],
      ];
      for (const [error, code] of cases) {
        const mapped = yield* failWith(error);
        expect(mapped.code, code).toBe(code);
        if (error._tag === "OverleafFilesystemError")
          expect(mapped.reason).toBe("online-only-file");
        expect(encodeError(mapped)).not.toContain(SECRET);
        expect(mapped.message).not.toContain("fatal");
      }
      // A missing token tells the agent how to get one, through the secure request.
      expect(
        (yield* failWith(new OverleafSyncRefusedError({ reason: "token-missing" }))).message,
      ).toContain("request_secret");
    }),
  );

  it.effect("saves the token from a secretRef; the value is in no input, output or error", () =>
    Effect.gen(function* () {
      const saved: string[] = [];
      let removed = 0;
      const consumed: Array<{ readonly ref: string; readonly projectId: string }> = [];
      const overleaf = fakeOverleaf({
        tokenStatus: Effect.sync(() => ({ saved: saved.length > 0 && removed === 0 })),
        saveToken: (token: string) =>
          token.includes(" ")
            ? Effect.fail(new OverleafSyncRefusedError({ reason: "token-missing" }))
            : Effect.sync(() => void saved.push(token)),
        removeToken: Effect.sync(() => void removed++),
      } as Partial<OverleafSyncShape>);
      let value = SECRET;
      const secrets = SecretRequests.of({
        answer: () => Effect.die("unused"),
        savedRef: () => Effect.die("unused"),
        saveToFile: () => Effect.die("unused"),
        savePasted: () => Effect.die("unused"),
        consume: (input) =>
          Effect.suspend(() => {
            consumed.push(input);
            return consumed.length > 2
              ? Effect.fail(new SecretRequestError({ reason: "ref_unavailable" }))
              : Effect.succeed(value);
          }),
      });
      const run = <A, E>(
        effect: Effect.Effect<
          A,
          E,
          | OverleafSync
          | SecretRequests
          | WorkspaceBindingResolver
          | AgentInvocationContext.AgentInvocationContext
        >,
      ) =>
        effect.pipe(
          provide(overleaf),
          Effect.provideService(SecretRequests, secrets),
          Effect.provideService(WorkspaceBindingResolver, workspaceResolverForTest(new Map())),
        );
      const ref = SecretRef.make("secret-ref:0123456789abcdef0123456789abcdef");

      // The tool takes no token: only a reference to a secret the user entered.
      const input = ScientOverleafToolkit.tools.scient_overleaf_token.parametersSchema;
      expect(Object.keys(input.fields)).toEqual(["action", "secretRef"]);

      const result = yield* run(overleafTokenForInvocation({ action: "save", secretRef: ref }));
      expect(saved).toEqual([SECRET]);
      expect(consumed).toEqual([{ ref, projectId: "project-1" }]);
      expect(result.saved).toBe(true);
      expect(encodeToken(result)).not.toContain(SECRET);
      expect(
        encodeToken(yield* run(overleafTokenForInvocation({ action: "status" }))),
      ).not.toContain(SECRET);

      // A value that is not a token is refused without repeating it.
      value = `${SECRET} with spaces`;
      const invalid = yield* Effect.flip(
        run(overleafTokenForInvocation({ action: "save", secretRef: ref })),
      );
      expect(invalid.code).toBe("token-invalid");
      expect(encodeError(invalid)).not.toContain(SECRET);
      // A used reference says so and points back to request_secret.
      const used = yield* Effect.flip(
        run(overleafTokenForInvocation({ action: "save", secretRef: ref })),
      );
      expect(used).toMatchObject({ code: "secret-unavailable" });
      expect(used.message).toContain("request_secret");
      expect((yield* Effect.flip(run(overleafTokenForInvocation({ action: "save" })))).code).toBe(
        "invalid-input",
      );

      const after = yield* run(overleafTokenForInvocation({ action: "remove" }));
      expect(after).toMatchObject({ saved: false });
      expect(removed).toBe(1);
    }),
  );

  it.effect("says when Overleaf moved under the choices, so they don't answer the new review", () =>
    Effect.gen(function* () {
      const review = {
        ...emptyReview(),
        needsDecision: true,
        conflicts: [{ key: "k2", paths: ["main.tex"], allowed: ["mine", "theirs"], chosen: null }],
      };
      const overleaf = fakeOverleaf({
        sync: () =>
          Effect.succeed({
            _tag: "needs-decision",
            review,
            activity: [],
            linkedElsewhere: false,
          }) as never,
      });
      const moved = yield* overleafSyncForInvocation({
        connectionId: "c-1",
        choices: [{ key: "k1", choice: "mine" }],
        reviewedRemote: "a".repeat(40),
      }).pipe(provide(overleaf));
      expect(moved.lines[0]).toContain(
        "Overleaf changed after the review your choices answered, so they don't answer this new review",
      );
      // An earlier attempt may already have applied them: never say they weren't.
      expect(moved.lines.join("\n")).not.toContain("not applied");
      expect(moved.lines).toContain(`- key k2: main.tex; allowed: mine, theirs`);
      const same = yield* overleafSyncForInvocation({
        connectionId: "c-1",
        choices: [{ key: "k1", choice: "mine" }],
        reviewedRemote: "b".repeat(40),
      }).pipe(provide(overleaf));
      expect(same.lines[0]).toBe(
        "Stopped at a conflict before applying this review: none of its changes were applied or sent.",
      );
      // The next call needs the review's Overleaf tree with its choices.
      expect(same.lines[1]).toContain(`reviewedRemote ${"b".repeat(40)}`);
    }),
  );

  it.effect("says a send-related change happened only when Overleaf accepted the send", () =>
    Effect.gen(function* () {
      const review = {
        ...emptyReview(),
        outgoing: [{ kind: "renamed" as const, from: "a.tex", to: "b.tex" }],
        warnings: [
          { kind: "rename", from: "a.tex", to: "b.tex" },
          { kind: "restores-older-version", path: "c.tex" },
        ],
      };
      const linesFor = (publication: unknown) =>
        overleafSyncForInvocation({ connectionId: "c-1" }).pipe(
          provide(
            fakeOverleaf({
              sync: () =>
                Effect.succeed({
                  _tag: "synced",
                  review,
                  adopted: {
                    applyId: "x",
                    outcome: "complete",
                    interrupted: [],
                    markerPaths: [],
                    baseGeneration: 1,
                  },
                  publication,
                  retried: false,
                  activity: [],
                  linkedElsewhere: false,
                }) as never,
            }),
          ),
          Effect.map((result) => result.lines),
        );
      const accepted = yield* linesFor({ _tag: "accepted", attemptNumber: 3 });
      expect(accepted.some((line) => line.startsWith("Renamed a.tex → b.tex"))).toBe(true);
      expect(accepted.some((line) => line.startsWith("Sent older versions of 1 file"))).toBe(true);
      const unknown = yield* linesFor({ _tag: "unknown", attemptNumber: 3 });
      expect(unknown.some((line) => line.startsWith("May have renamed a.tex → b.tex"))).toBe(true);
      expect(unknown.some((line) => line.includes("may or may not have arrived"))).toBe(true);
      for (const publication of [
        { _tag: "not-sent", attemptNumber: 3 },
        { _tag: "out-of-date", attemptNumber: 3 },
        { _tag: "blocked", reason: "attention" },
        { _tag: "not-verified" },
      ]) {
        const lines = yield* linesFor(publication);
        expect(
          lines.some((line) => /^(Renamed|Sent|May have)/u.test(line)),
          publication._tag,
        ).toBe(false);
        expect(
          lines.some(
            (line) => line.includes("nothing was sent") || line.startsWith("Nothing was sent"),
          ),
        ).toBe(true);
      }
      // A refused send names the possible causes, not a token change it can't know.
      const refused = yield* linesFor({ _tag: "not-sent", attemptNumber: 3 });
      expect(refused).toContain(
        "Nothing was sent: the folder, the project's workspace or the Overleaf token changed before sending. Sync again.",
      );
      expect(
        yield* linesFor({ _tag: "not-sent", attemptNumber: 3, reason: "rate-limited" }),
      ).toContain(
        "Nothing was sent: Overleaf is limiting Git requests right now. Sync again in a minute.",
      );
    }),
  );
});
