import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemWriteScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { ProjectListDirectoryError } from "@t3tools/contracts/project";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import {
  ArrowDownUp,
  BookmarkCheckIcon,
  LayoutGrid,
  ListFilterIcon,
  ListIcon,
  MessageSquareIcon,
  MoreVertical,
  Pause,
  Play,
  PodcastIcon,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { ProjectPickerButton } from "~/components/chat/DraftHeroHeadline";
import { joinHostPath } from "~/components/files/filePath";
import { subscribeProjectFilesRefresh } from "~/components/files/projectFilesQueryState";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { readLocalApi } from "~/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProjects } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { CollectionStar } from "../sources/CollectionDetail";
import { CollectionSelectionBar } from "../sources/CollectionSelectionBar";
import {
  CenteredState,
  COLLECTION_ROW,
  COLLECTION_ROW_BUTTON,
  CollectionListRow,
  CollectionSearchBar,
  PanelHeader,
  SOURCES_COLUMN,
} from "../sources/PanelChrome";
import { RowStar } from "../sources/SourceRow";
import { collectionDateHeading } from "../sources/sourceSections";
import { SourcesSectionHeading } from "../sources/SourcesList";
import { SourcesNameDialog, type SourcesNameRequest } from "../sources/SourcesNameDialog";
import {
  episodeKey,
  pairEpisodeFiles,
  usePodcastFileActions,
  type SavedEpisode,
} from "./podcastCollectionFiles";
import type { PodcastDocument } from "./podcastDocument";
import {
  EpisodePlayer,
  PodcastEpisodeDetail,
  playedSchema,
  readPosition,
  savePosition,
} from "./PodcastEpisodeView";
import {
  openPodcastCollection,
  startThreadPodcast,
  updatePodcastDraft,
  usePodcastCollectionEpisode,
} from "./threadPodcastDraft";
import type { PodcastSourceContext } from "./usePodcastSourceOpening";

const projectKey = (project: EnvironmentProject) =>
  JSON.stringify([project.environmentId, project.id]);
const isListDirectoryError = Schema.is(ProjectListDirectoryError);

/** The selected player can load metadata more than once for a single Play click. */
function requestEpisodePlayback(scriptPath: string | undefined) {
  let pending = true;
  return {
    scriptPath,
    take: () => {
      const shouldPlay = pending;
      pending = false;
      return shouldPlay;
    },
  };
}

type OpenEpisode = {
  episode: SavedEpisode;
  document: PodcastDocument | undefined;
  onBack: () => void;
  onMoved: (path: string) => void;
};

/** Opens or reuses a draft chat in the episode's project with the episode in its podcast tab. */
function useOpenEpisodeInProjectChat() {
  const gt = useGT();
  const openProjectDraft = useNewThreadHandler();
  return async ({ project, key }: SavedEpisode) => {
    try {
      const draft = await openProjectDraft(scopeProjectRef(project.environmentId, project.id), {
        envMode: "local",
        worktreePath: null,
      });
      if (draft)
        openPodcastCollection(
          scopeThreadRef(project.environmentId, draft.threadId),
          "project",
          key,
        );
    } catch {
      toastManager.add({ type: "error", title: gt`Could not open a chat in this project.` });
    }
  };
}

export function PodcastsPage({
  project,
  scopeProject = project,
  onResume,
  openEpisode,
  sourceContext,
  threadRef: suppliedThreadRef,
}: {
  project?: EnvironmentProject;
  scopeProject?: EnvironmentProject;
  onResume?: () => void;
  openEpisode?: OpenEpisode;
  sourceContext?: PodcastSourceContext;
  threadRef?: PodcastSourceContext["threadRef"];
}) {
  const threadRef = suppliedThreadRef ?? sourceContext?.threadRef;
  const gt = useGT();
  const projects = useProjects();
  const threadKey = threadRef ? scopedThreadKey(threadRef) : null;
  const focusedEpisode = usePodcastCollectionEpisode(threadKey);
  const [scope, setScope] = useState<"project" | "library">(project ? "project" : "library");
  const selectedProject = scope === "project" ? scopeProject : undefined;
  const visibleProjects = selectedProject ? [selectedProject] : projects;
  const startThread = useNewThreadHandler();
  const [trash, setTrash] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const start = async (project: EnvironmentProject) => {
    if (opening) return;
    setOpening(true);
    setError("");
    try {
      await startThreadPodcast({
        previous: threadRef,
        createDraft: async () => {
          const thread = await startThread(scopeProjectRef(project.environmentId, project.id), {
            freshDraft: true,
          });
          return thread ? scopeThreadRef(project.environmentId, thread.threadId) : undefined;
        },
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not open the podcast composer.`);
    }
    setOpening(false);
  };
  return (
    <main
      aria-label={gt`Podcasts`}
      className="group/collection relative flex min-h-0 flex-1 flex-col"
    >
      <SavedPodcasts
        key={JSON.stringify([trash, visibleProjects.map(projectKey)])}
        projects={visibleProjects}
        trash={trash}
        chatProject={scopeProject}
        {...(!trash &&
          focusedEpisode &&
          threadKey && {
            focus: {
              key: focusedEpisode,
              release: () => updatePodcastDraft(threadKey, { collectionEpisode: undefined }),
            },
          })}
        {...{ openEpisode, sourceContext }}
      >
        <PanelHeader
          {...(trash ? { title: gt`Podcast Trash`, onBack: () => setTrash(false) } : {})}
          {...(!trash &&
            scopeProject && {
              start: (
                <ToggleGroup
                  className="max-w-full shrink-0 *:min-w-0 *:shrink"
                  aria-label={gt`Podcast scope`}
                  value={[scope]}
                  onValueChange={([value]) => {
                    if (value === "project" || value === "library") setScope(value);
                  }}
                >
                  <Toggle value="project">
                    <span className="truncate">{gt`This project`}</span>
                  </Toggle>
                  <Toggle value="library">
                    <span className="truncate">{gt`My Library`}</span>
                  </Toggle>
                </ToggleGroup>
              ),
            })}
          action={
            trash ? undefined : (
              <div className="flex items-center gap-1">
                {selectedProject && onResume && (
                  <Button size="xs" variant="ghost" onClick={onResume}>
                    {gt`Current episode`}
                  </Button>
                )}
                {selectedProject ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={opening}
                    onClick={() => void start(selectedProject)}
                  >
                    <PodcastIcon />
                    {gt`New podcast`}
                  </Button>
                ) : (
                  <ProjectPickerButton
                    trigger={
                      <Button size="xs" variant="ghost" disabled={opening}>
                        <PodcastIcon />
                        {gt`New podcast`}
                      </Button>
                    }
                    onSelectProject={(project) => void start(project)}
                  />
                )}
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`More podcast options`}
                      />
                    }
                  >
                    <MoreVertical />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuItem onClick={() => setTrash(true)}>
                      <Trash2 />
                      {gt`Trash`}
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              </div>
            )
          }
        />
        {error && (
          <p role="alert" className="px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
      </SavedPodcasts>
    </main>
  );
}

type ProjectPodcasts = { project: EnvironmentProject; episodes: SavedEpisode[]; failed: boolean };

/**
 * Each project's episodes, loaded and refreshed on their own: a project shows once its folder is
 * listed, and a change in one project's Podcasts folder relists only that project.
 */
function useProjectPodcasts(projects: readonly EnvironmentProject[], trash: boolean) {
  const gt = useGT();
  const list = useAtomCommand(projectEnvironment.listDirectory, { reportFailure: false });
  const [loaded, setLoaded] = useState<ReadonlyMap<string, ProjectPodcasts>>(() => new Map());
  const controllers = useRef(new Map<string, AbortController>());
  const readEpisodes = async (
    project: EnvironmentProject,
    signal: AbortSignal,
  ): Promise<SavedEpisode[]> => {
    const { environmentId, workspaceRoot: cwd } = project;
    const result = await list(
      {
        environmentId,
        input: { cwd, relativeDirectory: "Podcasts", view: "ordinary", includeFileDates: true },
      },
      { signal },
    );
    if (result._tag !== "Success") {
      const error = squashAtomCommandFailure(result);
      // A failed look at the folder is a missing folder only if the project root lacks it.
      if (isListDirectoryError(error) && error.operation === "lstat-directory") {
        const root = await list(
          { environmentId, input: { cwd, relativeDirectory: "", view: "ordinary" } },
          { signal },
        );
        if (
          root._tag === "Success" &&
          root.value.complete &&
          !root.value.entries.some((entry) => entry.relativePath === "Podcasts")
        )
          return [];
      }
      throw error;
    }
    if (!result.value.complete) throw new Error(gt`Could not list all podcasts.`);
    const files = new Map(
      result.value.entries
        .filter((entry) => entry.kind === "file")
        .map((entry) => [entry.name, entry] as const),
    );
    return pairEpisodeFiles(files.keys())
      .filter((pair) => (pair.trash !== "") === trash)
      .map(({ stem, trash: suffix, audio, script, extraScript }) => {
        const path = "Podcasts/" + (audio ?? stem + ".mp3" + suffix);
        const added = files.get(audio ?? script ?? "")?.createdAtMs ?? null;
        return {
          key: episodeKey(project, extraScript ? "Podcasts/" + script : path),
          path,
          ...(script !== undefined && { scriptPath: "Podcasts/" + script }),
          ...(audio === undefined && { hasAudio: false as const }),
          title:
            /^podcast-[a-f0-9-]{32,}$/iu.test(stem) && added !== null
              ? gt`Podcast from ${{ date: new Date(added).toLocaleString() }}`
              : /__[a-f0-9]{8}$/u.test(stem)
                ? stem.slice(0, -10)
                : /-[a-f0-9]{8}$/u.test(stem)
                  ? stem.slice(0, -9).replace(/-/gu, " ")
                  : stem,
          project,
          added,
        };
      });
  };
  const load = (project: EnvironmentProject) => {
    const key = projectKey(project);
    controllers.current.get(key)?.abort();
    const controller = new AbortController();
    controllers.current.set(key, controller);
    void readEpisodes(project, controller.signal)
      .then(
        (episodes) => ({ project, episodes, failed: false }),
        () => ({ project, episodes: [], failed: true }),
      )
      .then((result) => {
        if (!controller.signal.aborted) setLoaded((previous) => new Map(previous).set(key, result));
      });
  };
  const stop = (project: EnvironmentProject) => {
    const key = projectKey(project);
    controllers.current.get(key)?.abort();
    controllers.current.delete(key);
  };
  return {
    loaded,
    reload: load,
    watchers: projects.map((project) => (
      <ProjectPodcastsWatch
        key={projectKey(project)}
        project={project}
        onChange={load}
        onStop={stop}
      />
    )),
  };
}

/** Lists one project's episodes on mount and again whenever its Podcasts folder may have changed. */
function ProjectPodcastsWatch({
  project,
  onChange,
  onStop,
}: {
  project: EnvironmentProject;
  onChange: (project: EnvironmentProject) => void;
  onStop: (project: EnvironmentProject) => void;
}) {
  const change = useEffectEvent(() => onChange(project));
  const stop = useEffectEvent(() => onStop(project));
  const { environmentId, id: projectId, workspaceRoot } = project;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Episodes are project files; this follows that project's file and podcast signals.
  useEffect(() => {
    change();
    const events = projectEnvironment.podcastJobEvents({ environmentId, input: { projectId } });
    const unsubscribeFiles = subscribeProjectFilesRefresh(environmentId, workspaceRoot, change);
    const unsubscribeEvents = appAtomRegistry.subscribe(events, (result) => {
      if (Option.getOrUndefined(AsyncResult.value(result))?.event.type === "episodes") change();
    });
    return () => {
      unsubscribeFiles();
      unsubscribeEvents();
      stop();
    };
  }, [environmentId, projectId, workspaceRoot]);
  return null;
}

const viewSchema = Schema.Literals(["list", "cards"]);
function SavedPodcasts({
  children,
  projects,
  trash,
  chatProject,
  focus,
  openEpisode,
  sourceContext,
}: {
  children: ReactNode;
  projects: readonly EnvironmentProject[];
  trash: boolean;
  chatProject: EnvironmentProject | undefined;
  focus?: { key: string; release: () => void } | undefined;
  openEpisode?: OpenEpisode | undefined;
  sourceContext?: PodcastSourceContext | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("last-added");
  const [filter, setFilter] = useState("all");
  const [view, setView] = useLocalStorage("scient.podcasts.view", "list", viewSchema);
  const [played, setPlayed] = useLocalStorage("scient.podcasts.played", [], playedSchema);
  const playedKeys = new Set(played);
  const [selection, setSelection] = useState<{
    key: string;
    script: boolean;
    inline?: boolean;
    playRequest?: ReturnType<typeof requestEpisodePlayback>;
  } | null>(() => {
    const key = openEpisode?.episode.key ?? focus?.key;
    return key ? { key, script: false } : null;
  });
  // A files refresh can change the pairing before the requested player mounts.
  const playRequestFor = (episode: SavedEpisode) =>
    selection?.playRequest?.scriptPath === episode.scriptPath
      ? selection?.playRequest?.take
      : undefined;
  const openInProjectChat = useOpenEpisodeInProjectChat();
  const [stars, setStars] = useLocalStorage("scient.podcasts.starred", [], playedSchema);
  const star = (keys: string[], value: boolean) =>
    setStars((previous) =>
      value ? [...new Set([...previous, ...keys])] : previous.filter((key) => !keys.includes(key)),
    );
  const [playing, setPlaying] = useState(false);
  const rowAudio = useRef<HTMLAudioElement | null>(null);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [rename, setRename] = useState<SourcesNameRequest | null>(null);
  const reveal = useAtomCommand(shellEnvironment.openInEditor);
  const panel = useRef<HTMLDivElement>(null);
  const toggleChecked = (key: string) =>
    setChecked((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const files = usePodcastFileActions((episode, path) => {
    setChecked((previous) => {
      const next = new Set(previous);
      next.delete(episode.key);
      return next;
    });
    setSelection((previous) => (previous?.key === episode.key ? null : previous));
    if (episode.key === focus?.key) focus.release();
    const newKey = episodeKey(episode.project, path);
    setStars((previous) =>
      previous.includes(episode.key)
        ? [...new Set(previous.map((key) => (key === episode.key ? newKey : key)))]
        : previous,
    );
    const saved = readPosition(episode.key);
    if (saved) {
      savePosition(newKey, saved);
      savePosition(episode.key, 0);
    }
    setPlayed((previous) =>
      previous.includes(episode.key)
        ? [
            ...new Set(
              previous.map((k) => (k === episode.key ? episodeKey(episode.project, path) : k)),
            ),
          ]
        : previous,
    );
    if (episode.key === openEpisode?.episode.key) openEpisode.onMoved(path);
  });
  const collection = useProjectPodcasts(projects, trash);
  const loaded = projects.flatMap((project) => collection.loaded.get(projectKey(project)) ?? []);
  const loading = loaded.length < projects.length;
  const failed = loaded.filter((result) => result.failed);
  const episodes = loaded.flatMap((result) => result.episodes);
  const search = query.trim().toLocaleLowerCase();
  const visible = episodes
    .filter(
      (e) =>
        (filter === "all" ||
          selection?.key === e.key ||
          (filter === "starred"
            ? stars.includes(e.key)
            : playedKeys.has(e.key) === (filter === "played"))) &&
        (e.title + " " + e.project.title).toLocaleLowerCase().includes(search),
    )
    .sort(
      (a, b) =>
        (sort === "last-added" ? (b.added ?? 0) - (a.added ?? 0) : 0) ||
        a.title.localeCompare(b.title) ||
        a.key.localeCompare(b.key),
    );
  // oxlint-disable-next-line react/purity -- Group by the current local calendar, just like Library.
  const heading = collectionDateHeading(Date.now(), messages);
  const groups = new Map<string, SavedEpisode[]>();
  for (const e of visible) {
    const label = sort === "last-added" ? heading(e.added) : "";
    const group = groups.get(label);
    if (group) group.push(e);
    else groups.set(label, [e]);
  }
  const sorts = [
    { value: "last-added", label: gt`Last added` },
    { value: "title", label: gt`Title` },
  ];
  const mark = (key: string, value: boolean) =>
    setPlayed((previous) =>
      value ? [...new Set([...previous, key])] : previous.filter((k) => k !== key),
    );
  const selected = visible.filter((e) => checked.has(e.key));
  const selecting = selected.length > 0;
  const canWrite = (e: SavedEpisode) =>
    readEnvironmentScope(e.project.environmentId, AuthFilesystemWriteScope);
  const markSelected = (value: boolean) => {
    const keys = new Set(selected.map((e) => e.key));
    setPlayed((previous) =>
      value ? [...new Set([...previous, ...keys])] : previous.filter((key) => !keys.has(key)),
    );
    setChecked(new Set());
  };
  const showActions = async (e: SavedEpisode, point: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;
    const disabled = files.busy || !canWrite(e);
    const items: ContextMenuItem[] = [
      ...(trash
        ? [{ id: "restore", label: gt`Restore`, disabled }]
        : [
            { id: "play", label: gt`Open player` },
            ...(e.scriptPath ? [{ id: "script", label: gt`Open script` }] : []),
            { id: "rename", label: gt`Rename`, disabled },
            {
              id: "reveal",
              label: gt`Show in project folder`,
              disabled: !readEnvironmentScope(
                e.project.environmentId,
                AuthOrchestrationOperateScope,
              ),
            },
          ]),
      ...(!trash
        ? [{ id: "star", label: stars.includes(e.key) ? gt`Remove star` : gt`Star` }]
        : []),
      { id: "select", label: checked.has(e.key) ? gt`Deselect` : gt`Select` },
      ...(trash
        ? []
        : [
            {
              id: "mark",
              label: playedKeys.has(e.key) ? gt`Mark as unplayed` : gt`Mark as played`,
            },
            {
              id: "trash",
              label: gt`Move to Trash`,
              destructive: true,
              icon: "trash",
              disabled,
            },
          ]),
    ];
    const detailMenu = selection?.key === e.key && !selection.inline;
    const action = await api.contextMenu.show(
      detailMenu ? items.filter((item) => ["rename", "reveal", "trash"].includes(item.id)) : items,
      point,
    );
    if (!panel.current) return;
    switch (action) {
      case "play":
      case "script":
        setSelection({ key: e.key, script: action === "script" });
        break;
      case "rename":
        setRename({
          title: gt`Rename podcast`,
          label: gt`Episode name`,
          initialName: e.title,
          action: gt`Rename`,
          onSubmit: async (name) => name === e.title || files.apply([e], { kind: "rename", name }),
        });
        break;
      case "reveal":
        await reveal({
          environmentId: e.project.environmentId,
          input: {
            cwd: joinHostPath(
              e.project.workspaceRoot,
              e.hasAudio === false && e.scriptPath ? e.scriptPath : e.path,
            ),
            editor: "file-manager",
            reveal: true,
          },
        });
        break;
      case "star":
        star([e.key], !stars.includes(e.key));
        break;
      case "select":
        setSelection(null);
        toggleChecked(e.key);
        break;
      case "mark":
        mark(e.key, !playedKeys.has(e.key));
        break;
      case "restore":
      case "trash":
        await files.apply([e], { kind: action });
        break;
    }
  };
  const detail =
    selection && !selection.inline
      ? (episodes.find((e) => e.key === selection.key) ??
        (openEpisode?.episode.key === selection.key &&
        !collection.loaded.has(projectKey(openEpisode.episode.project))
          ? openEpisode.episode
          : undefined))
      : undefined;
  if (detail && selection)
    return (
      <>
        {collection.watchers}
        <div ref={panel} className="flex min-h-0 flex-1 flex-col">
          <SourcesNameDialog request={rename} onClose={() => setRename(null)} />
          <PodcastEpisodeDetail
            key={detail.key}
            episode={detail}
            initialDocument={
              detail.key === openEpisode?.episode.key ? openEpisode.document : undefined
            }
            onBack={() => {
              if (detail.key === focus?.key) focus.release();
              if (detail.key === openEpisode?.episode.key) openEpisode.onBack();
              else setSelection(null);
            }}
            showTranscript={selection.script}
            takePlayRequest={playRequestFor(detail)}
            onTranscriptChange={(script) =>
              setSelection((current) =>
                current?.key === detail.key && current.script !== script
                  ? { ...current, script }
                  : current,
              )
            }
            sourceContext={sourceContext}
            toolbar={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Podcast actions`}
                onClick={(event) => {
                  const r = event.currentTarget.getBoundingClientRect();
                  void showActions(detail, { x: r.right, y: r.bottom });
                }}
              >
                <MoreVertical />
              </Button>
            }
            actions={
              <>
                {!trash &&
                  (!chatProject || projectKey(chatProject) !== projectKey(detail.project)) && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => void openInProjectChat(detail)}
                    >
                      <MessageSquareIcon />
                      {gt`Discuss in chat`}
                    </Button>
                  )}
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => mark(detail.key, !playedKeys.has(detail.key))}
                >
                  {playedKeys.has(detail.key) ? gt`Mark as unplayed` : gt`Mark as played`}
                </Button>
                <CollectionStar
                  starred={stars.includes(detail.key)}
                  label={stars.includes(detail.key) ? gt`Remove star` : gt`Star`}
                  onClick={() => star([detail.key], !stars.includes(detail.key))}
                />
              </>
            }
          />
        </div>
      </>
    );
  return (
    <>
      {collection.watchers}
      {children}
      <SourcesNameDialog request={rename} onClose={() => setRename(null)} />
      {selecting ? (
        <div className={SOURCES_COLUMN}>
          <CollectionSelectionBar
            count={selected.length}
            allVisibleSelected={visible.length === selected.length}
            selectAllLabel={gt`Select all shown podcasts`}
            onToggleAll={() =>
              setChecked(
                visible.length === selected.length ? new Set() : new Set(visible.map((e) => e.key)),
              )
            }
            onClear={() => setChecked(new Set())}
          >
            {trash ? (
              <Button
                variant="ghost"
                size="xs"
                disabled={files.busy || !selected.every(canWrite)}
                onClick={() => void files.apply(selected, { kind: "restore" })}
              >
                <RotateCcw />
                {gt`Restore`}
              </Button>
            ) : (
              <>
                <Menu>
                  <MenuTrigger render={<Button variant="ghost" size="xs" disabled={files.busy} />}>
                    <BookmarkCheckIcon />
                    {gt`Mark`}
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuItem
                      onClick={() =>
                        star(
                          selected.map((e) => e.key),
                          true,
                        )
                      }
                    >
                      {gt`Star`}
                    </MenuItem>
                    <MenuItem
                      onClick={() =>
                        star(
                          selected.map((e) => e.key),
                          false,
                        )
                      }
                    >
                      {gt`Remove star`}
                    </MenuItem>
                    <MenuItem onClick={() => markSelected(true)}>{gt`Mark as played`}</MenuItem>
                    <MenuItem onClick={() => markSelected(false)}>{gt`Mark as unplayed`}</MenuItem>
                  </MenuPopup>
                </Menu>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Move selected podcasts to Trash`}
                  disabled={files.busy || !selected.every(canWrite)}
                  onClick={() => void files.apply(selected, { kind: "trash" })}
                >
                  <Trash2 />
                </Button>
              </>
            )}
          </CollectionSelectionBar>
        </div>
      ) : (
        episodes.length > 0 && (
          <div className={SOURCES_COLUMN}>
            <CollectionSearchBar
              label={gt`Search podcasts`}
              placeholder={gt`Search podcasts`}
              clearLabel={gt`Clear search`}
              value={query}
              onChange={setQuery}
            >
              {!trash && (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant={filter === "all" ? "ghost" : "selected"}
                        aria-label={gt`Filter podcasts`}
                      />
                    }
                  >
                    <ListFilterIcon />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuRadioGroup
                      value={filter}
                      onValueChange={(value) => {
                        setSelection(null);
                        setFilter(value);
                      }}
                    >
                      <MenuRadioItem value="all">{gt`All podcasts`}</MenuRadioItem>
                      <MenuRadioItem value="unplayed">{gt`Unplayed`}</MenuRadioItem>
                      <MenuRadioItem value="starred">{gt`Starred`}</MenuRadioItem>
                      <MenuRadioItem value="played">{gt`Played`}</MenuRadioItem>
                    </MenuRadioGroup>
                  </MenuPopup>
                </Menu>
              )}
              <Select
                value={sort}
                items={sorts}
                onValueChange={(v) => {
                  if (v) setSort(v);
                }}
              >
                <SelectTrigger
                  size="compact"
                  variant="ghost"
                  className="w-auto shrink-0 cursor-pointer"
                  aria-label={gt`Sort podcasts`}
                >
                  <ArrowDownUp className="size-3.5" />
                  <SelectValue className="max-w-20 @max-[20rem]:hidden" />
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {sorts.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={view === "list" ? gt`Show as cards` : gt`Show as a list`}
                onClick={() => setView(view === "list" ? "cards" : "list")}
              >
                {view === "list" ? <LayoutGrid /> : <ListIcon />}
              </Button>
            </CollectionSearchBar>
          </div>
        )
      )}
      <div ref={panel} className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-auto">
        {loading && !episodes.length && (
          <CenteredState icon={<PodcastIcon />} title={gt`Loading podcasts…`} />
        )}
        {failed.map((r) => (
          <Button
            key={projectKey(r.project)}
            variant="ghost"
            size="sm"
            onClick={() => collection.reload(r.project)}
          >
            {gt`Could not load podcasts from ${{ project: r.project.title }}. Retry`}
          </Button>
        ))}
        {!loading && !visible.length && (episodes.length > 0 || !failed.length) && (
          <CenteredState
            icon={<PodcastIcon />}
            title={
              episodes.length
                ? gt`No matching podcasts`
                : trash
                  ? gt`Trash is empty`
                  : gt`No saved podcasts`
            }
          />
        )}
        {[...groups].map(([label, items], gi) => (
          <section key={label} className={SOURCES_COLUMN}>
            {label && <SourcesSectionHeading section={{ label, count: items.length, start: gi }} />}
            <div
              className={
                view === "cards"
                  ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-3 px-3"
                  : " "
              }
            >
              {items.map((e, i) => {
                const card = view === "cards";
                const selected = checked.has(e.key);
                const opened = selection?.key === e.key;
                const toggle = () => {
                  setSelection({ key: e.key, script: false });
                };
                const actions = (
                  <div
                    className={
                      "flex min-w-0 shrink-0 flex-wrap items-center gap-1 " +
                      (card
                        ? "col-span-full mt-1 justify-end border-t border-border/60 pt-2"
                        : "me-1")
                    }
                  >
                    {!trash && (
                      <>
                        <span className="flex w-3 justify-center">
                          {!playedKeys.has(e.key) && (
                            <span
                              role="img"
                              aria-label={gt`Unplayed`}
                              className="size-1.5 rounded-full bg-sky-500"
                            />
                          )}
                        </span>
                        {e.hasAudio !== false && (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={opened && playing ? gt`Pause` : gt`Play`}
                            onClick={() => {
                              if (opened && rowAudio.current) {
                                if (rowAudio.current.paused)
                                  void rowAudio.current.play().catch(() => setPlaying(false));
                                else rowAudio.current.pause();
                              } else {
                                rowAudio.current = null;
                                setPlaying(false);
                                setSelection({
                                  key: e.key,
                                  script: false,
                                  inline: !e.scriptPath,
                                  playRequest: requestEpisodePlayback(e.scriptPath),
                                });
                              }
                            }}
                          >
                            {opened && playing ? <Pause /> : <Play />}
                          </Button>
                        )}
                        <RowStar
                          title={e.title}
                          starred={stars.includes(e.key)}
                          onToggle={async () => star([e.key], !stars.includes(e.key))}
                        />
                      </>
                    )}
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Podcast actions`}
                      onClick={(event) => {
                        const bounds = event.currentTarget.getBoundingClientRect();
                        void showActions(e, { x: bounds.right, y: bounds.bottom });
                      }}
                    >
                      <MoreVertical />
                    </Button>
                  </div>
                );
                const content = (
                  <>
                    <div
                      className={
                        card
                          ? "group grid min-w-0 flex-1 grid-cols-[1.5rem_minmax(0,1fr)] grid-rows-[1fr_auto] items-start gap-x-2 gap-y-1 p-3"
                          : COLLECTION_ROW + (selected ? " bg-accent/35" : "")
                      }
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        void showActions(e, { x: event.clientX, y: event.clientY });
                      }}
                    >
                      {(card || selecting) && (
                        <span
                          className={
                            card ? "flex h-8 items-center justify-center" : "ms-1 flex shrink-0"
                          }
                        >
                          {selecting ? (
                            <Checkbox
                              checked={selected}
                              aria-label={gt`Select ${{ title: e.title }}`}
                              onCheckedChange={() => toggleChecked(e.key)}
                            />
                          ) : (
                            <PodcastIcon className="size-5 text-muted-foreground" aria-hidden />
                          )}
                        </span>
                      )}
                      <button
                        type="button"
                        className={COLLECTION_ROW_BUTTON}
                        aria-expanded={opened}
                        onClick={(event) =>
                          selecting || trash || event.ctrlKey || event.metaKey || event.shiftKey
                            ? toggleChecked(e.key)
                            : toggle()
                        }
                      >
                        {!card && <PodcastIcon className="size-5 shrink-0" />}
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          <span className="block text-sm font-medium">{e.title}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {e.project.title}
                          </span>
                        </span>
                      </button>
                      {actions}
                    </div>
                    {opened && (
                      <div
                        className={
                          view === "cards"
                            ? "min-w-0 px-3 pb-3 wrap-anywhere [&_audio]:min-w-0 [&_audio]:max-w-full [&_audio]:w-full"
                            : undefined
                        }
                      >
                        <EpisodePlayer
                          key={e.key}
                          takePlayRequest={playRequestFor(e)}
                          onAudio={(a) => {
                            rowAudio.current = a;
                          }}
                          onPlaying={setPlaying}
                          project={e.project}
                          cwd={e.project.workspaceRoot}
                          path={e.path}
                          initialScript={selection.script}
                          scriptPath={e.scriptPath}
                        />
                      </div>
                    )}
                  </>
                );
                return view === "cards" ? (
                  <div
                    key={e.key}
                    className={
                      "flex min-w-0 flex-col rounded-lg border transition-colors " +
                      (selected ? "border-primary/65 bg-primary/5" : "border-border bg-card")
                    }
                  >
                    {content}
                  </div>
                ) : (
                  <CollectionListRow key={e.key} divided={i > 0}>
                    {content}
                  </CollectionListRow>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
