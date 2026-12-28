import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { type PreviewEvent, PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";

/** Restarts used to end every tab. Now the ones nobody closes end here, the longest unused first. */
const MAX_SAVED_TABS = 200;
/** What a crash can lose. */
const SAVE_DELAY = "2 seconds";

const SavedTabsFile = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), tabs: Schema.Array(Schema.Unknown) }),
);
const decodeFile = Schema.decodeUnknownEffect(SavedTabsFile);
const encodeFile = Schema.encodeSync(SavedTabsFile);
const decodeTab = Schema.decodeUnknownOption(PreviewSessionSnapshot);

/** An address this long was cut short when the tab reported it, and could open another page. */
const CUT_URL_LENGTH = 2048;
/** A file's link names its token, a payload and its signature. Other sites use this path too. */
const SIGNED_FILE_PATH = /^\/api\/assets\/[\w-]{20,}\.[\w-]{20,}\//;

/**
 * The tab as a restart brings it back, or null for one that ends with the server: an Incognito one,
 * an agent's hidden one, a pop-up, an empty one, and a file's signed link, which stops working
 * within the hour.
 */
function keptTab(session: PreviewSessionSnapshot): PreviewSessionSnapshot | null {
  const { navStatus, threadId, tabId, updatedAt } = session;
  if (navStatus._tag === "Idle" || navStatus.url.length >= CUT_URL_LENGTH) return null;
  if (session.reveal === false || session.openerTabId !== undefined) return null;
  if (session.profileId === INCOGNITO_BROWSER_PROFILE_ID) return null;
  const url = URL.parse(navStatus.url);
  if (!url || !/^https?:$/.test(url.protocol) || SIGNED_FILE_PATH.test(url.pathname)) return null;
  const { viewport, colorScheme, zoomFactor, profileId, runtime, automationOwner } = session;
  return {
    threadId,
    tabId,
    asleep: true,
    // Its page loads again from the address, whether it had loaded, failed or was still loading.
    navStatus: { _tag: "Success", url: navStatus.url, title: navStatus.title },
    canGoBack: false,
    canGoForward: false,
    updatedAt,
    ...(viewport === undefined ? {} : { viewport }),
    ...(colorScheme === undefined ? {} : { colorScheme }),
    ...(zoomFactor === undefined ? {} : { zoomFactor }),
    ...(profileId === undefined ? {} : { profileId }),
    ...(runtime === undefined ? {} : { runtime }),
    ...(automationOwner === undefined ? {} : { automationOwner }),
  };
}

/** Each conversation's browser tabs, kept in one file so a restart brings them back. */
export class SavedTabs extends Context.Reference<{
  readonly load: Effect.Effect<ReadonlyArray<PreviewSessionSnapshot>>;
  readonly save: (sessions: Iterable<PreviewSessionSnapshot>) => Effect.Effect<void>;
}>("scient/browser/SavedTabs", {
  defaultValue: () => ({ load: Effect.succeed([]), save: () => Effect.void }),
}) {}

export const layer = Layer.effect(
  SavedTabs,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const filePath = path.join(config.stateDir, "server-browser", "open-tabs.json");
    const oneAtATime = yield* Semaphore.make(1);
    let saved = "";

    const load = fs.readFileString(filePath).pipe(
      Effect.tap((contents) => Effect.sync(() => (saved = contents))),
      Effect.flatMap(decodeFile),
      Effect.map(({ tabs }) =>
        tabs.flatMap((tab) => {
          const kept = Option.map(decodeTab(tab), keptTab);
          return Option.isSome(kept) && kept.value ? [kept.value] : [];
        }),
      ),
      Effect.catch((cause) =>
        cause._tag === "PlatformError" && cause.reason._tag === "NotFound"
          ? Effect.succeed([])
          : Effect.logWarning("could not bring back the browser tabs from before the restart", {
              cause,
            }).pipe(Effect.as([])),
      ),
    );

    const save = Effect.fn("SavedTabs.save")(
      function* (sessions: Iterable<PreviewSessionSnapshot>) {
        const tabs = [...sessions]
          .flatMap((session) => keptTab(session) ?? [])
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
          .slice(0, MAX_SAVED_TABS);
        const contents = encodeFile({ version: 1, tabs });
        if (contents === saved || (tabs.length === 0 && saved === "")) return;
        yield* writeFileStringAtomically({ filePath, contents, mode: 0o600 });
        saved = contents;
      },
      Effect.provideContext(files),
      Effect.catch((cause) => Effect.logWarning("could not save the open browser tabs", { cause })),
      oneAtATime.withPermits(1),
      Effect.uninterruptible,
    );

    return { load, save };
  }),
);

/**
 * Saves the server's tabs soon after each change, but for those that end with it. `finish` saves
 * them once more and then stops: run first as the server stops, it keeps them as they were before
 * their pages end.
 */
export const saveTabsOf = Effect.fn("SavedTabs.saveTabsOf")(function* (
  manager: {
    readonly sessions: Effect.Effect<ReadonlyArray<PreviewSessionSnapshot>>;
    readonly subscribeEvents: Effect.Effect<PubSub.Subscription<PreviewEvent>, never, Scope.Scope>;
  },
  endsWithServer: (session: PreviewSessionSnapshot) => boolean,
) {
  const { save } = yield* SavedTabs;
  let finished = false;
  const saveNow = Effect.gen(function* () {
    if (finished) return;
    const sessions = yield* manager.sessions;
    yield* save(sessions.filter((session) => !endsWithServer(session)));
  });
  const changes = yield* manager.subscribeEvents;
  // A page that keeps renaming itself is still saved: the wait starts at the first change.
  yield* PubSub.take(changes).pipe(
    Effect.andThen(Effect.sleep(SAVE_DELAY)),
    Effect.andThen(PubSub.takeUpTo(changes, Number.POSITIVE_INFINITY)),
    Effect.andThen(saveNow),
    Effect.forever,
    Effect.forkScoped,
  );
  return { finish: saveNow.pipe(Effect.andThen(Effect.sync(() => (finished = true)))) };
});
