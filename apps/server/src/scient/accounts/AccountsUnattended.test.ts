import { AccountId, WS_METHODS } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { makeAccountsRpcHandlers } from "./AccountsRpcHandlers.ts";
import { ACCOUNTS_AWAIT_PERSON } from "./awaitPerson.ts";
import type { CustomModelAccountResolver } from "../../customModels.ts";
import {
  makeHarness,
  memoryStore,
  recordingKeychain,
  website,
  windowLeases,
} from "./Accounts.testkit.ts";

const backgroundRunning = { desktopBackgroundRunning: true };
const paperQueue = {
  root: "/synthetic/project",
  waiting: 1,
  saved: 0,
  failed: 0,
  requests: [],
  paused: [],
};
const origin = "http://127.0.0.1:8080";
const modelKey = {
  name: "Synthetic model key",
  details: {
    kind: "api-key" as const,
    sites: [origin],
    auth: { type: "bearer" as const },
    purpose: "custom-models" as const,
  },
  secrets: { token: { type: "scient" as const, value: "synthetic-model-key" } },
};

/** A model catalog that keeps every resolver Accounts installs. */
const modelCatalogFixture = () => {
  const resolvers: Array<CustomModelAccountResolver> = [];
  const modelCatalog = {
    connections: Effect.succeed([]),
    readLegacy: () => Effect.undefined,
    removeLegacy: () => Effect.void,
    setBinding: () => Effect.succeed(true),
    installResolver: (resolve: CustomModelAccountResolver) =>
      Effect.sync(() => void resolvers.push(resolve)),
  };
  return { resolvers, modelCatalog };
};

it.effect("work before the person's first use of Accounts shows no prompt and loses nothing", () =>
  Effect.gen(function* () {
    const storage = memoryStore();
    const { keychain, reads } = yield* recordingKeychain(backgroundRunning);
    const { leases, atWindow } = yield* windowLeases(true);
    const before = yield* makeHarness({ storage, keychain, leases });
    const { accountId } = yield* before.service.save(website());
    const records = new Map(storage.blobs);
    reads.length = 0;

    yield* atWindow(false);
    const { service } = yield* makeHarness({ storage, keychain, leases });
    // What runs before any foreground use: paper recovery, then unattended work that asks first.
    yield* service.setPaperQueue(paperQueue);
    expect(yield* service.openWithoutPrompt).toBe(false);
    expect(reads).toEqual([]);
    expect(new Map(storage.blobs)).toEqual(records);

    // The next use with someone at a window opens the store, with everything in it.
    yield* atWindow(true);
    const snapshot = yield* service.snapshot;
    expect(reads).toHaveLength(1);
    expect(snapshot.accounts.map((account) => account.accountId)).toEqual([accountId]);
    expect(snapshot.paperQueues?.map((queue) => queue.root)).toEqual(["/synthetic/project"]);
  }),
);

it.effect.each([
  { host: "a desktop that quits with its last window", desktopBackgroundRunning: false },
  {
    host: "a backend its desktop did not launch, in a shell with the desktop's old flag",
    desktopBackgroundRunning: undefined,
    environment: { SCIENT_DESKTOP_BACKGROUND_RUNNING: "true" },
  },
] as const)("on $host, unattended work opens the store as before background running", (host) =>
  Effect.gen(function* () {
    const storage = memoryStore();
    const { keychain, reads } = yield* recordingKeychain(host);
    const { resolvers, modelCatalog } = modelCatalogFixture();
    // A provider probe before Accounts was ever opened opens it, and finds no such key.
    const before = yield* makeHarness({ storage, keychain, sourceOverrides: { modelCatalog } });
    const missing = yield* resolvers[0]!(
      AccountId.make("acc_synthetic-missing"),
      origin,
      "openai-completions",
    ).pipe(Effect.flip);
    expect(missing.reason).toBe("not-found");
    const { accountId } = yield* before.service.save(modelKey);

    // At the next start paper recovery opens the store, and a probe resolves the linked key.
    reads.length = 0;
    resolvers.length = 0;
    const restarted = yield* makeHarness({ storage, keychain, sourceOverrides: { modelCatalog } });
    yield* restarted.service.setPaperQueue(paperQueue);
    expect(reads).toHaveLength(1);
    const { token } = yield* resolvers[0]!(accountId, origin, "openai-completions");
    expect(Redacted.value(token)).toBe("synthetic-model-key");
    expect(reads).toHaveLength(1);

    // Other unattended work, such as renewal, opens it too.
    reads.length = 0;
    const { service } = yield* makeHarness({ storage, keychain });
    expect(yield* service.openWithoutPrompt).toBe(true);
    expect(reads).toHaveLength(1);
  }),
);

it.effect("an app's own Accounts request opens the store only with someone at a window", () =>
  Effect.gen(function* () {
    const storage = memoryStore();
    const { keychain, reads } = yield* recordingKeychain(backgroundRunning);
    const { leases, atWindow } = yield* windowLeases(true);
    yield* (yield* makeHarness({ storage, keychain, leases })).service.save(website());
    reads.length = 0;
    yield* atWindow(false);
    const { service } = yield* makeHarness({ storage, keychain, leases });
    const unused = () => Effect.die("unused");
    const handlers = makeAccountsRpcHandlers({
      accounts: service,
      observeRpcEffect: (_method, effect) => effect,
      observeRpcStream: (_method, stream) => stream,
      check: unused,
      linkKey: unused,
      restoreKeptKeys: unused,
      paperForSource: unused,
      plainKeys: { find: unused, keep: unused },
      papers: {
        request: unused,
        continue: unused,
        list: unused,
        signInAsPerson: unused,
        universityBrowse: unused,
        universities: unused,
        universitySignOut: unused,
      },
    });
    // A web tab left open in the background asks for the snapshot after the backend restarts.
    const refused = yield* Effect.flip(
      handlers[WS_METHODS.accountsSnapshot]({ omitExternalIdentities: true }),
    );
    // regression: every Accounts request counted as the person's, and opened the store.
    expect(refused.message).toBe(ACCOUNTS_AWAIT_PERSON);
    expect(reads).toEqual([]);
    // The person at the window: the same request opens it.
    yield* atWindow(true);
    yield* handlers[WS_METHODS.accountsSnapshot]({ omitExternalIdentities: true });
    expect(reads).toHaveLength(1);
  }),
);
