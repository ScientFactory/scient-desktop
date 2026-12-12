import type { NarrationPreference } from "../voice/PodcastNarrationSettings";
import { useAtomValue } from "@effect/atom-react";
import {
  MAX_PODCAST_TRANSCRIPT_CHARACTERS,
  WS_METHODS,
  type EnvironmentId,
  type PodcastLanguage,
  type ProjectId,
} from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";
import { useStore } from "zustand";
import { connectionAtomRuntime } from "../../connection/runtime";
import {
  refreshProjectFiles,
  subscribeProjectFilesRefresh,
} from "~/components/files/projectFilesQueryState";
import { useClientSettings, useClientSettingsHydrationStatus } from "~/hooks/useSettings";
import { languageLabel } from "~/lib/languageLabel";
import { appAtomRegistry, subscribeAtomChanges } from "~/rpc/atomRegistry";
import { useProject } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useCloudRecordingChoices } from "../voice/cloudDictation";
import { formatPodcastDocument } from "./podcastDocument";
import {
  podcastCloudProviderNames,
  podcastGrokInstance,
  podcastNarratorIssue,
  resolvePodcastNarrator,
} from "./podcastNarrator";
import type { PodcastVersion } from "./podcastVersions";
import {
  checkPodcastEpisode,
  emptyEpisode,
  isActivePodcastJob,
  lookUpPodcastEpisode,
  podcastEpisode,
  receivePodcastJobEvent,
  retainPodcastEpisode,
  sendPodcastJob,
  type PodcastJobClient,
} from "./podcastEpisodeJobs";

export const narratePassage = createEnvironmentRpcCommand(connectionAtomRuntime, {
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
  transcript,
  browseNarrators = false,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | undefined;
  episode: PodcastVersion | undefined;
  narration?: Partial<NarrationPreference> | undefined;
  language?: PodcastLanguage | undefined;
  /** The saved Markdown to publish beside the MP3; defaults to the formatted episode. */
  transcript?: string | undefined;
  browseNarrators?: boolean;
}) {
  const gt = useGT();
  const project = useProject(projectId ? { environmentId, projectId } : null);
  const root = project?.workspaceRoot;
  const providers = useEnvironmentProviders().get(environmentId);
  const canNarrate = useAtomValue(narratePassage.permissionAtom(environmentId));
  const canStart = useAtomValue(projectEnvironment.podcastJob.permissionAtom(environmentId));
  const phononInstance =
    projectId && canNarrate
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
    ...narration,
  }));
  const grokInstance = projectId && canNarrate ? podcastGrokInstance(providers) : undefined;
  const narrator = resolvePodcastNarrator(preference, environmentId, phononInstance, grokInstance);
  const cloudChoices = useCloudRecordingChoices(
    narrator.kind === "cloud" || browseNarrators ? environmentId : null,
  );
  const language = draftLanguage ?? episode?.settings.language ?? "en";
  const narratorIssue =
    hydration !== "ready"
      ? hydration === "failed"
        ? ("settings-failed" as const)
        : ("checking-settings" as const)
      : podcastNarratorIssue(narrator, language, cloudChoices, {
          hasProject: Boolean(projectId),
          canNarrateRemotely: canNarrate,
        });
  const narratorName =
    narrator.kind === "cloud"
      ? podcastCloudProviderNames[narrator.provider]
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
      case "chatgpt-unsupported":
        return gt`ChatGPT sign-in supports dictation. Choose Phonon or an API key for podcasts.`;
      case "phonon-unavailable":
        return gt`Phonon requires Scient Agent 0.2.0 or later enabled on this device and permission to use it.`;
      case "grok-unavailable":
        return gt`Grok narration requires Scient Agent 0.2.0 or later, signed in to Grok on this device.`;
      case "cloud-unselected":
        return gt`Choose a cloud narrator connected to this environment.`;
      case "language":
        return gt`${{ narrator: narratorName }} can’t narrate in ${{ language: languageLabel(language, navigator.language) }}. Choose another narrator or language.`;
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
  const staged = Boolean(state.server?.audioStaged);
  const hasProject = Boolean(projectId && root);
  const listingFailed = gt`Couldn’t check the Podcasts folder for saved audio.`;
  const client = root ? podcastJobClient(environmentId, root, listingFailed) : undefined;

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

  const generate = (next: PodcastVersion | undefined = episode) => {
    if (!next || !projectId || !client || !canStart) return;
    const { key: nextKey, episode: nextEntry } = podcastEpisode(environmentId, {
      projectId,
      stem: next.stem,
      ...(next.scriptVersionId ? { versionId: next.scriptVersionId } : {}),
    });
    const current = nextEntry.store.getState();
    if (current.requesting || isActivePodcastJob(current.server)) return;
    const saveOnly = (next === episode && staged) || current.server?.audioStaged;
    if (narratorIssue && !saveOnly) return;
    const contents = (next === episode ? transcript : undefined) ?? formatPodcastDocument(next);
    if (contents.length > MAX_PODCAST_TRANSCRIPT_CHARACTERS) {
      nextEntry.store.setState({
        checked: true,
        requestError: gt`The script and its settings exceed the podcast file limit.`,
      });
      return;
    }
    const engine =
      narrator.kind === "phonon" || narrator.kind === "grok"
        ? { provider: narrator.kind, engineId: narrator.engineId }
        : narrator.kind === "cloud"
          ? { provider: narrator.provider, engineId: narrator.engineId }
          : undefined;
    const { settings } = next;
    void sendPodcastJob(
      nextKey,
      nextEntry,
      client,
      {
        action: "start",
        projectId,
        stem: next.stem,
        ...(next.scriptVersionId ? { versionId: next.scriptVersionId } : {}),
        transcript: contents,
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
    );
  };

  const { server } = state;
  const active = isActivePodcastJob(server);
  const failed =
    (server?.phase === "failed" || server?.phase === "interrupted") && server.message
      ? server.message
      : undefined;
  const errorMessage = state.lookupError ?? state.requestError ?? failed;
  return {
    root,
    path: state.path,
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
          : server?.phase === "queued"
            ? gt`Waiting for the project narrator…`
            : server?.phase === "narrating"
              ? gt`Generating podcast audio…`
              : server?.phase === "saving"
                ? gt`Finishing save…`
                : "",
    progress:
      server && (server.phase === "queued" || server.phase === "narrating")
        ? { completed: server.completed, total: server.total }
        : undefined,
    error: errorMessage
      ? {
          message: errorMessage,
          lookup: state.lookupError !== undefined,
          invalidScript:
            !state.lookupError && !state.requestError && Boolean(server?.invalidScript),
        }
      : null,
    canStop: active && server?.phase !== "saving" && !state.requesting,
    canStart: canStart && hasProject,
    usesPhonon: narrator.kind === "phonon",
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
