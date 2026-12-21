import "../../index.css";
import { page } from "vite-plus/test/browser";
import { ConfirmDialogHost } from "~/components/ConfirmDialogHost";
import { isMacPlatform } from "~/lib/utils";
import { defaultEpisode } from "./podcastVersions";
import { lookUpPodcastEpisode, podcastEpisode, retainPodcastEpisode } from "./podcastEpisodeJobs";
import { formatPodcastDocument } from "./podcastDocument";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type PodcastJobState,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { tagPodcastRecording } from "@t3tools/shared/podcastRecording";
import { AsyncResult, type Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { scientPodcastSurface } from "../rightPanel/surfaces";
import { PodcastsPage } from "./PodcastCollection";
import { jobs, useThreadPodcastHasEpisode } from "./podcastComposerJobs";
import {
  completeThreadPodcast,
  deleteThreadPodcast,
  hasUnfinishedThreadPodcast,
  openPodcastCollection,
  releasePodcastInputs,
  startThreadPodcast,
  updatePodcastDraft,
  useThreadPodcastDraft,
} from "./threadPodcastDraft";

type Move = { from: string; to: string };
const fixture = vi.hoisted(() => ({
  // Podcasts folder file names by workspace root.
  folders: new Map<string, string[]>(),
  listings: [] as string[],
  moves: [] as Move[][],
  projects: [] as EnvironmentProject[],
  scripts: new Map<string, string>(),
  menuAction: "trash",
  events: new Map<string, unknown>(),
  draftRequests: [] as Array<{ threadId: string; freshDraft: boolean }>,
  nextThreadId: "",
}));

vi.mock(import("~/state/use-atom-command"), async (original) => {
  const { projectEnvironment } = await import("~/state/projects");
  const { changeEntriesCommand } = await import("../files/changeEntriesCommand");
  const success = (value: unknown) => ({ _tag: "Success" as const, value });
  return {
    ...(await original()),
    useAtomCommand: ((command: unknown) => {
      if (command === projectEnvironment.listDirectory)
        return async ({ input }: { input: { cwd: string; relativeDirectory: string } }) => {
          fixture.listings.push(input.cwd);
          const names = fixture.folders.get(input.cwd) ?? [];
          return success({
            complete: true,
            entries: names.map((name) => ({
              name,
              relativePath: "Podcasts/" + name,
              kind: "file",
              readOnly: false,
              createdAtMs: 1,
            })),
          });
        };
      if (command === projectEnvironment.readFileOrdered)
        return async ({ input }: { input: { relativePath: string } }) => {
          const contents = fixture.scripts.get(input.relativePath);
          if (contents === undefined) throw new Error("Script is missing from the fixture.");
          return success({ contents });
        };
      if (command === changeEntriesCommand)
        return async ({ input }: { input: { cwd: string; change: { items: Move[] } } }) => {
          fixture.moves.push(input.change.items);
          const names = fixture.folders.get(input.cwd) ?? [];
          fixture.folders.set(
            input.cwd,
            names.map((name) => {
              const item = input.change.items.find((move) => move.from === "Podcasts/" + name);
              return item ? item.to.slice("Podcasts/".length) : name;
            }),
          );
          return success({});
        };
      return async () => success(undefined);
    }) as never,
  };
});
vi.mock(import("~/state/projects"), async (original) => {
  const actual = await original();
  const { Atom: AtomModule, AsyncResult: AsyncResultModule } = await import("effect/reactivity");
  const atoms = new Map<string, Atom.Writable<unknown>>();
  return {
    ...actual,
    projectEnvironment: {
      ...actual.projectEnvironment,
      podcastJobEvents: (({ input }: { input: { projectId: string } }) => {
        let atom = atoms.get(input.projectId);
        if (!atom) {
          atom = AtomModule.make<unknown>(AsyncResultModule.initial());
          atoms.set(input.projectId, atom);
          fixture.events.set(input.projectId, atom);
        }
        return atom;
      }) as never,
    },
  };
});
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => fixture.projects,
  useProject: (ref) => fixture.projects.find((project) => project.id === ref?.projectId) ?? null,
}));
vi.mock(import("~/components/files/FilePreviewPanel"), async (original) => ({
  ...(await original()),
  WorkspaceAudioPreview: ({ name }) => <audio aria-label={name} controls />,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));
vi.mock(import("~/localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({ contextMenu: { show: async () => fixture.menuAction } })) as never,
}));
vi.mock(import("~/hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => async (_project: unknown, options?: { freshDraft?: boolean }) => {
    const threadId = fixture.nextThreadId;
    fixture.draftRequests.push({ threadId, freshDraft: options?.freshDraft === true });
    return { threadId, draftId: threadId + "-draft" };
  }) as never,
}));

const environmentId = EnvironmentId.make("podcast-collection");
const project = (id: string): EnvironmentProject =>
  ({ environmentId, id: ProjectId.make(id), title: id, workspaceRoot: "/" + id }) as never;

function reset(folders: Record<string, string[]>, projects: EnvironmentProject[]) {
  fixture.folders = new Map(Object.entries(folders));
  fixture.listings = [];
  fixture.moves = [];
  fixture.projects = projects;
  fixture.scripts.clear();
  fixture.menuAction = "trash";
  fixture.draftRequests = [];
  fixture.nextThreadId = `${projects[0]?.id ?? "collection"}-new-podcast`;
}

it("plays a paired episode once after verification and keeps ordinary opens silent", async () => {
  const talks = project("paired-playback");
  const stem = "Field notes";
  const versionId = "00000000-0000-4000-8000-000000000001";
  const script = "Synthetic field notes.";
  reset({ [talks.workspaceRoot]: [stem + ".md", stem + ".mp3"] }, [talks]);
  fixture.scripts.set(
    `Podcasts/${stem}.md`,
    formatPodcastDocument({
      scriptVersionId: versionId,
      settings: defaultEpisode,
      script,
      focus: "",
      sources: [],
      library: [],
    }),
  );
  const { key, episode } = podcastEpisode(environmentId, { projectId: talks.id, stem, versionId });
  using _episode = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  const verification = Promise.withResolvers<PodcastJobState | null>();
  const checked = lookUpPodcastEpisode(episode, {
    job: () => verification.promise,
    listPodcasts: async () => [],
    refresh: () => {},
  });
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const source = location.origin + "/synthetic-podcast.mp3";
  const audioSource = vi
    .spyOn(HTMLMediaElement.prototype, "currentSrc", "get")
    .mockReturnValue(source);
  const originalFetch = window.fetch.bind(window);
  const tagged = tagPodcastRecording(Uint8Array.of(255, 243), {
    engine: "kokoro",
    model: "kokoro-q8",
    voices: ["am_adam", "af_heart"],
  });
  const fetchAudio = vi.spyOn(window, "fetch").mockImplementation(async (input, init) =>
    input === source
      ? new Response(Uint8Array.from(tagged), {
          status: 206,
          headers: { "Content-Range": `bytes 0-${tagged.length - 1}/${tagged.length}` },
        })
      : originalFetch(input, init),
  );
  try {
    await using screen = await render(<PodcastsPage project={talks} />);
    await screen.getByRole("button", { name: "Play", exact: true }).click();
    await expect.element(screen.getByText(script)).toBeInTheDocument();
    const audio = screen.getByLabelText(stem + ".mp3");
    await expect.element(audio).not.toBeInTheDocument();
    expect(play).not.toHaveBeenCalled();

    verification.resolve({
      jobId: "00000000-0000-4000-8000-000000000002",
      phase: "ready",
      completed: 1,
      total: 1,
      audioPath: `Podcasts/${stem}.mp3`,
    });
    await checked;
    await expect.element(audio).toBeVisible();
    const player = audio.element();
    player.dispatchEvent(new Event("loadedmetadata"));
    player.dispatchEvent(new Event("loadedmetadata"));
    expect(play).toHaveBeenCalledTimes(1);

    await screen.getByRole("button", { name: "Back to Podcasts" }).click();
    await screen.getByRole("button", { name: /^Field notes/u }).click();
    await expect.element(audio).toBeVisible();
    audio.element().dispatchEvent(new Event("loadedmetadata"));
    await expect.element(screen.getByText("Kokoro · kokoro-q8")).toBeVisible();
    await expect.element(screen.getByText("Adam", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Heart", { exact: true })).toBeVisible();
    expect(fetchAudio).toHaveBeenCalledWith(
      source,
      expect.objectContaining({
        headers: { Range: "bytes=0-1023" },
      }),
    );
    expect(play).toHaveBeenCalledTimes(1);

    await screen.getByRole("button", { name: "Back to Podcasts" }).click();
    fixture.menuAction = "script";
    await screen.getByRole("button", { name: "Podcast actions" }).click();
    await expect.element(screen.getByText(script)).toBeVisible();
    await expect.element(audio).toBeVisible();
    audio.element().dispatchEvent(new Event("loadedmetadata"));
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    fetchAudio.mockRestore();
    audioSource.mockRestore();
    play.mockRestore();
  }
});

it("still plays an audio-only episode inline", async () => {
  const talks = project("inline-playback");
  reset({ [talks.workspaceRoot]: ["Recording.mp3"] }, [talks]);
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  try {
    await using screen = await render(<PodcastsPage project={talks} />);
    await screen.getByRole("button", { name: "Play", exact: true }).click();
    const audio = screen.getByLabelText("Recording.mp3");
    await expect.element(audio).toBeVisible();
    audio.element().dispatchEvent(new Event("loadedmetadata"));
    expect(play).toHaveBeenCalledTimes(1);
    await expect
      .element(screen.getByRole("button", { name: "Back to Podcasts" }))
      .not.toBeInTheDocument();
  } finally {
    play.mockRestore();
  }
});

it("pairs a recording and script whose names differ in case and trashes both", async () => {
  const talks = project("talks");
  reset({ "/talks": ["Talk.MP3", "talk.md", "notes.txt"] }, [talks]);
  await using screen = await render(<PodcastsPage project={talks} />);
  await expect.element(screen.getByRole("button", { name: /^Talk/u })).toBeVisible();
  expect(screen.getByRole("button", { name: "Podcast actions" }).elements()).toHaveLength(1);

  await screen.getByRole("button", { name: "Podcast actions" }).click();
  await expect.poll(() => fixture.moves).toHaveLength(1);
  const suffix = fixture.moves[0]![0]!.to.slice("Podcasts/Talk.MP3".length);
  expect(suffix).toMatch(/^\.podcast-trash-[0-9a-f-]{36}$/u);
  expect(fixture.moves[0]).toEqual([
    { from: "Podcasts/Talk.MP3", to: "Podcasts/Talk.MP3" + suffix },
    { from: "Podcasts/talk.md", to: "Podcasts/talk.md" + suffix },
  ]);
  await expect.element(screen.getByText("No saved podcasts")).toBeVisible();
});

it("keeps a desktop render in Collections when trashing a bulk selection", async () => {
  const talks = project("bulk-rendering");
  reset({ [talks.workspaceRoot]: ["Active.md", "Idle.md"] }, [talks]);
  const { key, episode } = podcastEpisode(environmentId, {
    projectId: talks.id,
    stem: "Active",
  });
  using _render = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  episode.store.setState({ local: { controller: new AbortController() } });

  await using screen = await render(<PodcastsPage project={talks} />);
  const active = screen.getByRole("button", { name: /^Active/u });
  const idle = screen.getByRole("button", { name: /^Idle/u });
  await active.click({ modifiers: [isMacPlatform(navigator.platform) ? "Meta" : "Control"] });
  await idle.click();
  await screen.getByRole("button", { name: "Move selected podcasts to Trash" }).click();
  await expect.element(idle).not.toBeInTheDocument();
  await expect.element(active).toBeVisible();
  expect(fixture.moves).toEqual([
    [
      {
        from: "Podcasts/Idle.md",
        to: expect.stringMatching(/^Podcasts\/Idle\.md\.podcast-trash-/u),
      },
    ],
  ]);
});

it("relists only the project whose podcasts changed", async () => {
  const first = project("first");
  const second = project("second");
  reset({ "/first": ["One.mp3"], "/second": ["Two.mp3"] }, [first, second]);
  await using screen = await render(<PodcastsPage />);
  await expect.element(screen.getByRole("button", { name: /^One/u })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Two/u })).toBeVisible();
  expect(fixture.listings.toSorted()).toEqual(["/first", "/second"]);

  fixture.folders.set("/first", ["One.mp3", "Three.mp3"]);
  appAtomRegistry.set(
    fixture.events.get(first.id) as Atom.Writable<unknown>,
    AsyncResult.success({ event: { type: "episodes" }, sequence: 1 }),
  );
  await expect.element(screen.getByRole("button", { name: /^Three/u })).toBeVisible();
  expect(fixture.listings.toSorted()).toEqual(["/first", "/first", "/second"]);
});

function ComposerState({ threadRef }: { threadRef: ScopedThreadRef }) {
  const draft = useThreadPodcastDraft(scopedThreadKey(threadRef));
  const hasEpisode = useThreadPodcastHasEpisode(threadRef);
  return (
    <>
      <output aria-label="Composer">
        {draft.showEpisode || hasEpisode || draft.savedEpisode ? "episode" : "setup"}
      </output>
      <output aria-label="Saved recording">{draft.savedEpisode}</output>
      <output aria-label="Uploads">{draft.sources.files.map(({ name }) => name).join(", ")}</output>
      <output aria-label="Inputs">
        {JSON.stringify([draft.title, draft.text, draft.folder ?? null, draft.sources.paths])}
      </output>
      <output aria-label="Library items">
        {JSON.stringify(draft.sources.library.map(({ id }) => id))}
      </output>
      <output aria-label="Preferences">{JSON.stringify([draft.language, draft.twoHosts])}</output>
    </>
  );
}

it("starts in a distinct fresh draft while leaving an ongoing podcast job in place", async () => {
  const talks = project("fresh");
  reset({ "/fresh": [] }, [talks]);
  const threadRef = scopeThreadRef(environmentId, ThreadId.make("previous-podcast"));
  const threadKey = scopedThreadKey(threadRef);
  const next = scopeThreadRef(environmentId, ThreadId.make(fixture.nextThreadId));
  updatePodcastDraft(threadKey, {
    showEpisode: true,
    title: "Last week's prompt",
    text: "Pasted notes",
    folder: "old",
    sources: { paths: ["old.pdf"], library: [{ id: "paper", title: "Paper" }], files: [] },
    language: "fr",
    twoHosts: true,
  });
  const writing = new AbortController();
  jobs.setState({ [threadKey]: { submitted: {} as never, writing } });
  await using screen = await render(
    <>
      <PodcastsPage project={talks} threadRef={threadRef} />
      <ComposerState threadRef={next} />
    </>,
  );
  await screen.getByRole("button", { name: "New podcast" }).click();
  await expect
    .poll(() => fixture.draftRequests)
    .toEqual([{ threadId: next.threadId, freshDraft: true }]);
  await expect
    .poll(() => selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, next))
    .toEqual(scientPodcastSurface);
  await expect.element(screen.getByLabelText("Composer")).toHaveTextContent("setup");
  expect(jobs.getState()[threadKey]?.writing).toBe(writing);
  expect(writing.signal.aborted).toBe(false);
  await expect
    .element(screen.getByLabelText("Inputs"))
    .toHaveTextContent(JSON.stringify(["", "", null, []]));
  await expect
    .element(screen.getByLabelText("Preferences"))
    .toHaveTextContent(JSON.stringify([defaultEpisode.language, false]));
  expect(hasUnfinishedThreadPodcast(threadRef)).toBe(true);
  deleteThreadPodcast(threadRef);
  expect(writing.signal.aborted).toBe(true);
  expect(jobs.getState()[threadKey]).toBeUndefined();
});

it("keeps an edited review script when starting over is cancelled", async () => {
  const talks = project("review");
  reset({ "/review": [] }, [talks]);
  const threadRef = scopeThreadRef(environmentId, ThreadId.make("previous-review"));
  const key = scopedThreadKey(threadRef);
  const next = scopeThreadRef(environmentId, ThreadId.make(fixture.nextThreadId));
  const episode = {
    settings: defaultEpisode,
    stem: "Draft",
    script: "Edited script",
    focus: "",
    library: [],
    sources: [],
  };
  jobs.setState({ [key]: { submitted: {} as never, reviewFirst: true, episode } });
  updatePodcastDraft(key, {
    text: "Review notes",
    sources: { paths: [], library: [], files: [new File(["notes"], "notes.txt")] },
  });
  openPodcastCollection(threadRef, "project");
  await using screen = await render(
    <>
      <PodcastsPage project={talks} threadRef={threadRef} />
      <ConfirmDialogHost />
      <ComposerState threadRef={threadRef} />
    </>,
  );
  const start = screen.getByRole("button", { name: "New podcast" });
  await start.click();
  await expect.element(page.getByRole("button", { name: "Cancel" })).toHaveFocus();
  expect(fixture.draftRequests).toEqual([]);
  expect(jobs.getState()[key]?.episode?.script).toBe("Edited script");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect
    .poll(() => selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef))
    .toEqual(scientPodcastSurface);
  expect(fixture.draftRequests).toEqual([]);
  expect(jobs.getState()[key]?.episode?.script).toBe("Edited script");
  const openScient = useRightPanelStore.getState().openScient;
  const open = vi
    .spyOn(useRightPanelStore.getState(), "openScient")
    .mockImplementation((ref, surface) => {
      if (ref.threadId === next.threadId) throw new Error("Could not open the new composer.");
      openScient(ref, surface);
    });
  try {
    await start.click();
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect.element(screen.getByText("Could not open the new composer.")).toBeVisible();
    expect(jobs.getState()[key]?.episode?.script).toBe("Edited script");
    await expect.element(screen.getByLabelText("Uploads")).toHaveTextContent("notes.txt");
  } finally {
    open.mockRestore();
  }
  fixture.draftRequests.length = 0;
  await start.click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect.poll(() => jobs.getState()[key]).toBeUndefined();
  await expect.element(screen.getByLabelText("Uploads")).toBeEmptyDOMElement();
  await expect
    .element(screen.getByLabelText("Inputs"))
    .toHaveTextContent(JSON.stringify(["", "", null, []]));
  expect(fixture.draftRequests).toEqual([{ threadId: next.threadId, freshDraft: true }]);
  expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, next)).toEqual(
    scientPodcastSurface,
  );
});

it("checks the previous review before creating a draft for Files and Library sources", async () => {
  const previous = scopeThreadRef(environmentId, ThreadId.make("review-before-sources"));
  const next = scopeThreadRef(environmentId, ThreadId.make("new-podcast-from-sources"));
  const oldKey = scopedThreadKey(previous);
  jobs.setState({
    [oldKey]: {
      submitted: {} as never,
      reviewFirst: true,
      episode: {
        settings: defaultEpisode,
        stem: "Draft",
        script: "Edited script",
        focus: "",
        library: [],
        sources: [],
      },
    },
  });
  const draft = Promise.withResolvers<ScopedThreadRef>();
  const createDraft = vi.fn(() => draft.promise);
  await using screen = await render(
    <>
      <button
        type="button"
        onClick={() =>
          void startThreadPodcast({
            previous,
            createDraft,
            sources: { files: ["new.pdf"], library: [{ id: "new-paper", title: "New paper" }] },
          })
        }
      >
        Make a podcast
      </button>
      <ConfirmDialogHost />
      <ComposerState threadRef={next} />
    </>,
  );
  await screen.getByRole("button", { name: "Make a podcast" }).click();
  await expect.element(page.getByRole("button", { name: "Cancel" })).toHaveFocus();
  expect(createDraft).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect.poll(() => createDraft.mock.calls.length).toBe(1);
  expect(jobs.getState()[oldKey]?.episode?.script).toBe("Edited script");
  draft.resolve(next);
  await expect
    .element(screen.getByLabelText("Inputs"))
    .toHaveTextContent('["","",null,["new.pdf"]]');
  await expect.element(screen.getByLabelText("Library items")).toHaveTextContent('["new-paper"]');
  expect(jobs.getState()[oldKey]).toBeUndefined();
});

it("drops submitted sources after writing and keeps a disk link after publication", async () => {
  const ref = scopeThreadRef(environmentId, ThreadId.make("finished-podcast-retention"));
  const key = scopedThreadKey(ref);
  const version = "00000000-0000-4000-8000-000000000001";
  const episode = {
    settings: defaultEpisode,
    scriptVersionId: version,
    script: "A completed script.",
    stem: "Field notes",
    focus: "",
    library: [],
    sources: [],
  };
  const submitted = { language: defaultEpisode.language, twoHosts: false };
  const writing = new AbortController();
  updatePodcastDraft(key, {
    text: "Source text",
    sources: { paths: [], library: [], files: [new File(["notes"], "notes.txt")] },
  });
  jobs.setState({ [key]: { submitted, episode, writing } });
  await using screen = await render(<ComposerState threadRef={ref} />);
  completeThreadPodcast(key, version, "Podcasts/Field notes.mp3");
  expect(jobs.getState()[key]?.writing).toBe(writing);
  await expect.element(screen.getByLabelText("Uploads")).toHaveTextContent("notes.txt");

  jobs.setState({ [key]: { submitted, episode } });
  releasePodcastInputs(key);
  await expect.element(screen.getByLabelText("Uploads")).toBeEmptyDOMElement();
  expect(jobs.getState()[key]?.episode?.script).toBe(episode.script);
  completeThreadPodcast(key, "old-version", "Podcasts/Old.mp3");
  expect(jobs.getState()[key]?.episode).toBe(episode);
  completeThreadPodcast(key, version, "Podcasts/Field notes.mp3");
  expect(jobs.getState()[key]).toBeUndefined();
  expect(hasUnfinishedThreadPodcast(ref)).toBe(false);
  await expect
    .element(screen.getByLabelText("Saved recording"))
    .toHaveTextContent("Podcasts/Field notes.mp3");

  deleteThreadPodcast(ref);
  await expect.element(screen.getByLabelText("Composer")).toHaveTextContent("setup");
  await expect.element(screen.getByLabelText("Saved recording")).toBeEmptyDOMElement();
});

it("trashes only the selected recording if an extension-case sibling appears", async () => {
  const talks = project("case");
  reset({ "/case": ["Talk.mp3"] }, [talks]);
  await using screen = await render(<PodcastsPage project={talks} />);
  await expect.element(screen.getByRole("button", { name: /^Talk/u })).toBeVisible();
  fixture.folders.set("/case", ["Talk.mp3", "Talk.MP3"]);
  await screen.getByRole("button", { name: "Podcast actions" }).click();
  await expect.poll(() => fixture.moves).toHaveLength(1);
  expect(fixture.moves[0]?.map((move) => move.from)).toEqual(["Podcasts/Talk.mp3"]);
});

it("keeps a script's star when the recording arrives", async () => {
  const talks = project("pending");
  reset({ "/pending": ["Seed.md"] }, [talks]);
  await using screen = await render(<PodcastsPage project={talks} />);
  const star = screen.getByRole("button", { name: /star: Seed/i });
  await star.click();
  await expect.element(star).toHaveAttribute("aria-pressed", "true");
  fixture.folders.set("/pending", ["Seed.md", "Seed.mp3"]);
  appAtomRegistry.set(
    fixture.events.get(talks.id) as Atom.Writable<unknown>,
    AsyncResult.success({ event: { type: "episodes" }, sequence: 1 }),
  );
  await expect.element(screen.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await expect.element(star).toHaveAttribute("aria-pressed", "true");
});
