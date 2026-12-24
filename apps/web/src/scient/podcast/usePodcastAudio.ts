import type { NarrationPreference } from "../voice/PodcastNarrationSettings";
import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_PHONON_PODCAST_VOICES,
  DESKTOP_PODCAST_NARRATOR_NAMES,
  type PodcastLanguage,
} from "@t3tools/contracts/scient/chatGptDictation";
import {
  MAX_PODCAST_TRANSCRIPT_CHARACTERS,
  type PodcastJobState,
  type ProjectPodcastJobInput,
} from "@t3tools/contracts/project";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";
import { useStore } from "zustand";
import { connectionAtomRuntime } from "../../connection/runtime";
import {
  refreshProjectFiles,
  subscribeProjectFilesRefresh,
} from "~/components/files/projectFilesQueryState";
import { useClientSettings, useClientSettingsHydrationStatus } from "~/hooks/useSettings";
import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";
import { appAtomRegistry, subscribeAtomChanges } from "~/rpc/atomRegistry";
import { useProject } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useCloudRecordingChoices } from "../voice/cloudDictation";
import {
  supportsPodcastModelManagement,
  useInstalledDesktopNarrators,
  useInstalledPhononVoices,
  useInstalledPodcastModels,
} from "./PodcastSpeechModelSetup";
import { formatPodcastDocument } from "./podcastDocument";
import {
  renderLocalPodcast,
  type LocalPodcastNarrator,
  type PodcastOpening,
} from "./renderLocalPodcast";
import {
  podcastCloudProviderNames,
  podcastGrokInstance,
  podcastNarrationLanguages,
  podcastNarratorIssue,
  resolvePodcastNarrator,
} from "./podcastNarrator";
import type { PodcastVersion } from "./podcastVersions";
import {
  checkPodcastEpisode,
  emptyEpisode,
  followPodcastJob,
  isActivePodcastJob,
  isPodcastFileMovePending,
  lookUpPodcastEpisode,
  pendingPodcastAudio,
  podcastEpisode,
  receivePodcastJobEvent,
  retainPodcastEpisode,
  sendPodcastJob,
  type PodcastJobClient,
} from "./podcastEpisodeJobs";
import { desktopPodcastVoiceOptions, useDesktopPodcastVoices } from "./usePodcastVoices";

const narratePassage = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "voice:narrate",
  tag: WS_METHODS.voiceNarrate,
  concurrency: { mode: "parallel" },
});

const projectWatches = new Map<string, { views: number; release: () => void }>();

function failureMessage(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Success") return undefined;
  const cause = squashAtomCommandFailure(result);
  return cause instanceof Error ? cause.message : String(cause);
}

function podcastJobClient(
  environmentId: EnvironmentId,
  root: string,
  listingFailed: string,
): PodcastJobClient {
  return {
    job: async (input, signal) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.podcastJob,
        { environmentId, input },
        { signal, reportFailure: false },
      );
      if (result._tag !== "Success") throw new Error(failureMessage(result));
      return result.value;
    },
    listPodcasts: async (signal) => {
      const listing = await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.listDirectory,
        { environmentId, input: { cwd: root, relativeDirectory: "Podcasts", view: "ordinary" } },
        { signal, reportFailure: false },
      );
      if (listing._tag === "Success")
        return listing.value.entries.filter(({ kind }) => kind === "file").map(({ name }) => name);
      // Only a folder that cannot be found fails before it is read; a new project has none yet.
      const cause = squashAtomCommandFailure(listing);
      if (
        typeof cause === "object" &&
        cause !== null &&
        "operation" in cause &&
        cause.operation === "lstat-directory"
      )
        return [];
      throw new Error(listingFailed);
    },
    refresh: () => refreshProjectFiles(environmentId, root),
  };
}

/** Job states and Podcasts-folder changes for one project, shared by every view in it. */
function watchProject(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  client: PodcastJobClient,
) {
  const key = JSON.stringify([environmentId, projectId]);
  let watch = projectWatches.get(key);
  if (!watch) {
    let sequence = -1;
    // Each (re)subscription starts with an `episodes` event, which reconciles every shown episode.
    const release = subscribeAtomChanges(
      projectEnvironment.podcastJobEvents({ environmentId, input: { projectId } }),
      (result) => {
        if (!AsyncResult.isSuccess(result) || result.value.sequence === sequence) return;
        sequence = result.value.sequence;
        receivePodcastJobEvent(environmentId, projectId, result.value.event, client);
      },
    );
    watch = { views: 0, release };
    projectWatches.set(key, watch);
  }
  const current = watch;
  current.views++;
  return () => {
    if (--current.views) return;
    current.release();
    projectWatches.delete(key);
  };
}

/**
 * Narration for one episode, run by the project's server. The server keeps narrating when every
 * view closes; a view asks for the job's status once and then follows the project's job events.
 */
export function usePodcastAudio({
  environmentId,
  projectId,
  episode,
  narration,
  language: draftLanguage,
  draftHosts = 1,
  transcript,
  savedScriptCwd,
  onScriptSaved,
  browseNarrators = false,
  onSaved,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | undefined;
  episode: PodcastVersion | undefined;
  narration?: Partial<NarrationPreference> | undefined;
  language?: PodcastLanguage | undefined;
  draftHosts?: 1 | 2;
  /** The saved Markdown to publish beside the MP3; defaults to the formatted episode. */
  transcript?: string | undefined;
  /** The workspace where the transcript already lives at this episode's relative output path. */
  savedScriptCwd?: string | undefined;
  onScriptSaved?: (versionId: string, cwd: string) => void;
  browseNarrators?: boolean;
  onSaved?: (versionId: string | undefined, path: string) => void;
}) {
  const gt = useGT();
  const project = useProject(projectId ? { environmentId, projectId } : null);
  const root = project?.workspaceRoot;
  const providers = useEnvironmentProviders().get(environmentId);
  const phononEnabled = useClientSettings((settings) => settings.podcastPhononEnabled !== false);
  const canNarrate = useAtomValue(narratePassage.permissionAtom(environmentId));
  const canStart = useAtomValue(projectEnvironment.podcastJob.permissionAtom(environmentId));
  const phononInstance =
    phononEnabled && projectId && canNarrate
      ? providers?.find((p) => {
          const version = p.installedVersion === undefined ? p.version : p.installedVersion;
          return (
            p.enabled &&
            p.installed &&
            p.driver === "scient" &&
            version &&
            compareSemverVersions(version, "0.2.0") >= 0
          );
        })?.instanceId
      : undefined;
  const hydration = useClientSettingsHydrationStatus();
  const preference = useClientSettings((s): NarrationPreference => ({
    ...(s.podcastNarrationEngine ? { podcastNarrationEngine: s.podcastNarrationEngine } : {}),
    ...(s.podcastCloudSelection ? { podcastCloudSelection: s.podcastCloudSelection } : {}),
    podcastSpeechModel: s.podcastSpeechModel,
    ...narration,
  }));
  const grokInstance = projectId && canNarrate ? podcastGrokInstance(providers) : undefined;
  const installed = useInstalledDesktopNarrators();
  const kokoro = useInstalledPodcastModels();
  const installedPhononVoices = useInstalledPhononVoices();
  const language = draftLanguage ?? episode?.settings.language ?? "en";
  const local = supportsPodcastModelManagement()
    ? { installed, kokoro, phonon: phononEnabled && installedPhononVoices.length > 0 }
    : undefined;
  const narratorFor = (candidate: PodcastLanguage) =>
    resolvePodcastNarrator(
      preference,
      environmentId,
      phononInstance,
      grokInstance,
      local && { ...local, language: candidate },
    );
  const narrator = narratorFor(language);
  const [enabledDesktopVoices] = useDesktopPodcastVoices(
    narrator.kind === "desktop" ? narrator.model : "chatterbox",
  );
  const desktopVoiceOptions =
    narrator.kind === "desktop"
      ? desktopPodcastVoiceOptions(narrator.model, language, enabledDesktopVoices)
      : [];
  const desktopVoiceHelp = gt`Two speakers need two enabled voices for this language. Add a voice in narration settings, or choose One speaker in podcast setup.`;
  const cloudChoices = useCloudRecordingChoices(
    narrator.kind === "cloud" || browseNarrators ? environmentId : null,
  );
  const narratorIssue =
    hydration !== "ready"
      ? hydration === "failed"
        ? ("settings-failed" as const)
        : ("checking-settings" as const)
      : (podcastNarratorIssue(narrator, language, cloudChoices, {
          hasProject: Boolean(projectId),
          canNarrateRemotely: canNarrate,
        }) ??
        (narrator.kind === "desktop" &&
        (episode?.settings.hosts ?? draftHosts) === 2 &&
        desktopVoiceOptions.length < 2
          ? "desktop-voices-unavailable"
          : null));
  const narratorName =
    narrator.kind === "cloud"
      ? podcastCloudProviderNames[narrator.provider]
      : narrator.kind === "desktop"
        ? DESKTOP_PODCAST_NARRATOR_NAMES[narrator.model]
        : narrator.kind === "kokoro"
          ? "Kokoro"
          : narrator.kind === "grok" || narrator.kind === "grok-unavailable"
            ? "Grok"
            : "Phonon";
  const unavailable = (() => {
    switch (narratorIssue) {
      case "checking-settings":
        return gt`Loading narration settings…`;
      case "settings-failed":
        return gt`Couldn’t load narration settings.`;
      case "off":
        return gt`Narration is off. Choose a narrator to generate audio.`;
      case "desktop-model-unavailable":
        return gt`Download the selected model in narration settings to generate audio.`;
      case "desktop-voices-unavailable":
        return desktopVoiceHelp;
      case "chatgpt-unsupported":
        return gt`ChatGPT sign-in supports dictation. Choose Phonon or an API key for podcasts.`;
      case "phonon-unavailable":
        return gt`Phonon requires Scient Agent 0.2.0 or later enabled on this device and permission to use it.`;
      case "grok-unavailable":
        return gt`Grok narration requires Scient Agent 0.2.0 or later, signed in to Grok on this device.`;
      case "cloud-unselected":
        return gt`Choose a cloud narrator connected to this environment.`;
      case "language":
        return gt`${{ narrator: narratorName }} can’t narrate in ${{ language: speechLanguageLabel(language, navigator.language) }}. Choose another narrator or language.`;
      case "project":
        return gt`Select a project to use cloud narration.`;
      case "permission":
        return gt`You don’t have permission to use cloud narration in this environment.`;
      case "checking-key":
        return gt`Checking the ${{ provider: narratorName }} API key…`;
      case "key-check-failed":
        return gt`Couldn’t check the ${{ provider: narratorName }} API key.`;
      case "key-disconnected":
        return gt`The ${{ provider: narratorName }} API key is disconnected. Reconnect it or choose another narrator.`;
      case "cloud-unsupported":
        return gt`This cloud engine only supports transcription. Choose another narrator.`;
      case null:
        return null;
    }
  })();

  const versionId = episode?.scriptVersionId;
  const target =
    episode && projectId
      ? podcastEpisode(environmentId, {
          projectId,
          stem: episode.stem,
          ...(versionId ? { versionId } : {}),
        })
      : undefined;
  const entry = target?.episode;
  const state = useStore(entry?.store ?? emptyEpisode);
  const staged = Boolean(
    state.server?.audioStaged ||
    (state.pendingAudio &&
      episode &&
      pendingPodcastAudio(state, transcript ?? formatPodcastDocument(episode))),
  );
  const hasProject = Boolean(projectId && root);
  const listingFailed = gt`Couldn’t check the Podcasts folder for saved audio.`;
  const client = root ? podcastJobClient(environmentId, root, listingFailed) : undefined;

  const saveLocalScript = async (
    stem: string,
    contents: string,
    signal: AbortSignal,
    requireSaved: boolean,
  ) => {
    if (!root || !client) return;
    if (contents.length > MAX_PODCAST_TRANSCRIPT_CHARACTERS)
      throw new Error(gt`The script and its settings exceed the podcast file limit.`);
    const path = { cwd: root, relativePath: `Podcasts/${stem}.md` };
    signal.throwIfAborted();
    // Let an already dispatched create report success even if Stop races with the write.
    const saved = requireSaved
      ? undefined
      : await runAtomCommand(
          appAtomRegistry,
          projectEnvironment.writeFile,
          {
            environmentId,
            input: { ...path, contents, createOnly: true },
          },
          { reportFailure: false },
        );
    if (saved?._tag === "Success") {
      client.refresh();
      return;
    }
    signal.throwIfAborted();
    const existing = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.readFileOrdered,
      {
        environmentId,
        input: path,
      },
      { signal, reportFailure: false },
    );
    signal.throwIfAborted();
    if (
      existing._tag === "Success" &&
      !existing.value.truncated &&
      existing.value.contents === contents
    )
      return;
    throw new Error(
      saved ? failureMessage(saved) : gt`The episode files are no longer in the project.`,
    );
  };

  const checkEpisode = useEffectEvent(() => {
    if (entry && client) checkPodcastEpisode(entry, client);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the project's server jobs while a podcast view is open.
  useEffect(() => {
    if (!projectId || !root) return;
    return watchProject(
      environmentId,
      projectId,
      podcastJobClient(environmentId, root, listingFailed),
    );
  }, [environmentId, projectId, root, listingFailed]);
  const key = target?.key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the episode's job once, then again when its project's files change.
  useEffect(() => {
    if (!key || !entry || !root) return;
    const releaseView = retainPodcastEpisode(key, entry);
    checkEpisode();
    const stopRefresh = subscribeProjectFilesRefresh(environmentId, root, () => checkEpisode());
    return () => {
      stopRefresh();
      releaseView();
    };
  }, [environmentId, key, entry, root]);

  const generate = (
    next: PodcastVersion | undefined = episode,
    opening?: Pick<PodcastOpening, "remainder" | "prepared"> & { controller: AbortController },
  ) => {
    if (!next || !projectId || !client || !canStart) return false;
    const { key: nextKey, episode: nextEntry } = podcastEpisode(environmentId, {
      projectId,
      stem: next.stem,
      ...(next.scriptVersionId ? { versionId: next.scriptVersionId } : {}),
    });
    const current = nextEntry.store.getState();
    const moving = () => isPodcastFileMovePending(environmentId, projectId, next.stem);
    if (current.local || current.requesting || isActivePodcastJob(current.server) || moving())
      return false;
    const contents = (next === episode ? transcript : undefined) ?? formatPodcastDocument(next);
    const pending = pendingPodcastAudio(current, contents);
    const saveOnly =
      (next === episode && staged) || current.server?.audioStaged || Boolean(pending);
    const requireSaved = (next === episode && savedScriptCwd === root) || Boolean(current.server);
    if (narratorIssue && !saveOnly) return false;
    // Script writing can outlast a change to the voice catalogue.
    if (
      !saveOnly &&
      narrator.kind === "desktop" &&
      next.settings.hosts === 2 &&
      desktopPodcastVoiceOptions(narrator.model, next.settings.language).length < 2
    ) {
      nextEntry.store.setState({ checked: true, requestError: desktopVoiceHelp });
      return false;
    }
    if (contents.length > MAX_PODCAST_TRANSCRIPT_CHARACTERS) {
      nextEntry.store.setState({
        checked: true,
        requestError: gt`The script and its settings exceed the podcast file limit.`,
      });
      return false;
    }
    const versionId = next.scriptVersionId;
    const saved =
      onSaved &&
      ((state: PodcastJobState) => {
        if (state.phase === "ready" && state.audioPath) onSaved(versionId, state.audioPath);
      });
    const submit = (
      input: Extract<ProjectPodcastJobInput, { action: "start" | "publish-local" }>,
      noJob: string,
      finished = saved,
    ) => {
      const releaseEpisode = finished ? retainPodcastEpisode(nextKey, nextEntry) : undefined;
      const releaseProject = finished ? watchProject(environmentId, projectId, client) : undefined;
      const start = sendPodcastJob(nextKey, nextEntry, client, input, noJob);
      if (finished)
        followPodcastJob(
          nextEntry,
          start,
          () => {
            releaseProject?.();
            releaseEpisode?.();
          },
          finished,
        );
      return start;
    };
    if (pending && !current.server?.audioStaged) {
      void submit(pending, gt`The project did not save the narration.`);
      return true;
    }
    if (current.pendingAudio) nextEntry.store.setState({ pendingAudio: undefined });
    const runLocal = (localNarrator: LocalPodcastNarrator, alreadySaved = requireSaved) => {
      if (moving()) return;
      const controller = opening?.controller ?? new AbortController();
      const releaseEpisode = retainPodcastEpisode(nextKey, nextEntry);
      const releaseProject = watchProject(environmentId, projectId, client);
      let previewUrl: string | undefined;
      nextEntry.store.setState({ local: { controller }, requestError: undefined });
      const renderAndPublish = async () => {
        const finalTranscript = opening
          ? opening.remainder.then((remainder) =>
              formatPodcastDocument({ ...next, script: next.script + "\n\n" + remainder }),
            )
          : Promise.resolve(contents);
        const saved = finalTranscript.then(async (complete) => {
          await saveLocalScript(next.stem, complete, controller.signal, alreadySaved);
          if (versionId && root) onScriptSaved?.(versionId, root);
          controller.signal.throwIfAborted();
          return complete;
        });
        if (!opening) await saved;
        const rendering = renderLocalPodcast(
          localNarrator,
          next.script,
          next.settings,
          controller.signal,
          (completed, total) => {
            nextEntry.store.setState({
              local: {
                ...nextEntry.store.getState().local,
                controller,
                ...(total === undefined ? {} : { progress: { completed, total } }),
              },
            });
          },
          opening && {
            remainder: opening.remainder,
            prepared: opening.prepared,
            onPreview: (audio) => {
              if (controller.signal.aborted) return;
              previewUrl = URL.createObjectURL(new Blob([audio], { type: "audio/mpeg" }));
              nextEntry.store.setState({
                local: { ...nextEntry.store.getState().local, controller, previewUrl },
              });
            },
          },
        );
        const [audioResult, transcriptResult] = await Promise.allSettled([rendering, saved]);
        controller.signal.throwIfAborted();
        if (transcriptResult.status === "rejected") throw transcriptResult.reason;
        if (audioResult.status === "rejected") throw audioResult.reason;
        const rendered = audioResult.value;
        await submit(
          {
            action: "publish-local",
            projectId,
            stem: next.stem,
            ...(next.scriptVersionId ? { versionId: next.scriptVersionId } : {}),
            narrator: {
              provider: "desktop",
              engineId: rendered.engineId,
              language: next.settings.language,
              dual: next.settings.hosts === 2,
              voices: rendered.voices,
            },
            transcript: transcriptResult.value,
            audio: rendered.mp3,
          },
          gt`The project did not save the narration.`,
        );
      };
      void renderAndPublish()
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            nextEntry.store.setState({
              checked: true,
              requestError: error instanceof Error ? error.message : String(error),
            });
          }
        })
        .finally(() => {
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          nextEntry.store.setState({ local: undefined });
          releaseProject();
          releaseEpisode();
        });
    };
    const { settings } = next;
    const extraPhononVoice = [settings.phononVoice, settings.secondPhononVoice].some(
      (voice) =>
        voice !== undefined &&
        !DEFAULT_PHONON_PODCAST_VOICES.some((id) => id === voice) &&
        installedPhononVoices.includes(voice),
    );
    if (!saveOnly) {
      if (narrator.kind === "phonon" && extraPhononVoice) {
        runLocal({ kind: "local-phonon" });
        return true;
      }
      if (
        narrator.kind === "desktop" ||
        narrator.kind === "kokoro" ||
        narrator.kind === "local-phonon"
      ) {
        runLocal(narrator);
        return true;
      }
    }
    const engine =
      narrator.kind === "phonon" || narrator.kind === "grok"
        ? { provider: narrator.kind, engineId: narrator.engineId }
        : narrator.kind === "cloud"
          ? { provider: narrator.provider, engineId: narrator.engineId }
          : undefined;
    const fallback = saveOnly
      ? undefined
      : narrator.kind === "phonon"
        ? narrator.fallback
        : undefined;
    void submit(
      {
        action: "start",
        projectId,
        stem: next.stem,
        ...(next.scriptVersionId ? { versionId: next.scriptVersionId } : {}),
        transcript: contents,
        ...(requireSaved ? { requireSaved: true } : {}),
        // Without a narrator the server publishes the audio it staged for this transcript.
        ...(!saveOnly && engine && !narratorIssue
          ? {
              narrator: {
                ...engine,
                language: settings.language,
                dual: settings.hosts === 2,
                ...(settings.reverseVoices ? { reverseVoices: true } : {}),
                ...(settings.phononVoice ? { phononVoice: settings.phononVoice } : {}),
                ...(settings.secondPhononVoice
                  ? { secondPhononVoice: settings.secondPhononVoice }
                  : {}),
              },
            }
          : {}),
      },
      gt`The project did not start the narration job.`,
      fallback
        ? (state) => {
            if (state.phase === "failed" && state.canFallbackToKokoro && !state.audioStaged)
              runLocal({ kind: "kokoro", model: fallback, installed: true }, true);
            else saved?.(state);
          }
        : saved,
    );
    return true;
  };

  const { server } = state;
  const active = isActivePodcastJob(server);
  const failed =
    !state.local &&
    (server?.phase === "failed" || server?.phase === "interrupted") &&
    server.message
      ? server.message
      : undefined;
  const errorMessage = state.lookupError ?? state.requestError ?? failed;
  return {
    root,
    path: state.path,
    openingAudioUrl: state.local?.previewUrl,
    checked: state.checked,
    stopped: server?.phase === "stopped",
    saving: server?.phase === "saving",
    staged,
    stage:
      state.requesting === "cancel"
        ? gt`Stopping…`
        : state.requesting === "start"
          ? staged
            ? gt`Finishing save…`
            : gt`Starting narration…`
          : state.local
            ? gt`Generating podcast audio…`
            : server?.phase === "queued"
              ? gt`Waiting for the project narrator…`
              : server?.phase === "narrating"
                ? gt`Generating podcast audio…`
                : server?.phase === "saving"
                  ? gt`Finishing save…`
                  : "",
    progress:
      state.local?.progress ??
      (server && (server.phase === "queued" || server.phase === "narrating")
        ? { completed: server.completed, total: server.total }
        : undefined),
    error: errorMessage
      ? {
          message: errorMessage,
          lookup: state.lookupError !== undefined,
          invalidScript:
            !state.lookupError && !state.requestError && Boolean(server?.invalidScript),
        }
      : null,
    canStop: (Boolean(state.local) || (active && server?.phase !== "saving")) && !state.requesting,
    canStart: canStart && hasProject,
    usesPhonon: narrator.kind === "phonon" || narrator.kind === "local-phonon",
    languages: podcastNarrationLanguages(narratorFor),
    desktopVoiceOptions,
    narrator,
    narratorIssue,
    cloudChoices,
    unavailable,
    canGenerate: canStart && hasProject && (!unavailable || staged),
    generate,
    retryLookup: () => {
      if (entry && client) void lookUpPodcastEpisode(entry, client);
    },
    stop: () => {
      if (!key || !entry || !projectId || !client || !episode) return;
      const current = entry.store.getState();
      if (current.local && !current.requesting) {
        current.local.controller.abort();
        return;
      }
      if (!isActivePodcastJob(current.server) || current.server?.phase === "saving") return;
      void sendPodcastJob(
        key,
        entry,
        client,
        {
          action: "cancel",
          projectId,
          stem: episode.stem,
          ...(versionId ? { versionId } : {}),
        },
        gt`The project did not stop the narration job.`,
      );
    },
  };
}

export type PodcastAudio = ReturnType<typeof usePodcastAudio>;
