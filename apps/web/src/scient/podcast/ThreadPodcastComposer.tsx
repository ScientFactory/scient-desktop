import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import {
  MAX_PODCAST_SCRIPT_CHARACTERS,
  PODCAST_LANGUAGES,
  supportsPodcastLanguage,
  type ModelSelection,
  type PodcastLanguage,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { pickModelSelection } from "@t3tools/shared/model";
import {
  DESKTOP_PODCAST_VOICES,
  desktopVoiceSupportsLanguage,
} from "@t3tools/shared/desktopPodcastVoices";
import { PODCAST_VOICES, podcastStemForTitle } from "@t3tools/shared/podcastDocument";
import { useGT } from "gt-react";
import { PodcastIcon } from "lucide-react";
import { useStore } from "zustand";
import {
  ComposerEffortColumn,
  describeComposerEffort,
} from "~/components/chat/ComposerModelEffort";
import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import type { TraitsSelectionInput } from "~/components/chat/TraitsPicker";
import { AudioPreview } from "~/components/files/AudioPreview";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  NativeSelect,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { languageLabel } from "~/lib/languageLabel";
import { newMessageId } from "~/lib/utils";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "~/modelSelection";
import { applyProviderInstanceSettings, deriveProviderInstanceEntries } from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { PanelHeader } from "../sources/PanelChrome";
import { EpisodeNarrationSelect } from "../voice/PodcastNarrationSettings";
import { PodcastsPage } from "./PodcastCollection";
import { episodeKey, trashSuffix } from "./podcastCollectionFiles";
import { jobs } from "./podcastComposerJobs";
import { focusEpisodeHeading } from "./PodcastEpisodeView";
import { podcastSpeechProvider } from "./podcastNarrator";
import { PodcastNarratorStatus } from "./PodcastNarratorStatus";
import { PodcastScriptText } from "./PodcastScriptText";
import {
  canPreviewPodcastOpening,
  finishPodcastContinuation,
  parsePodcastWriterReply,
  reviewPodcastScript,
  validatePodcastScript,
} from "./podcastScriptWriter";
import { PodcastSourceList } from "./PodcastSourceList";
import { includedPodcastSources, PodcastSources, useReadEpisodeSources } from "./PodcastSources";
import type { PodcastSourceResult } from "./podcastSourceReport";
import { createPodcastWritingPrompts } from "./podcastWriting";
import {
  defaultEpisode,
  isTargetMinutes,
  MAX_PODCAST_MINUTES,
  type PodcastVersion,
} from "./podcastVersions";
import {
  openPodcastCollection,
  resetThreadPodcast,
  updatePodcastDraft,
  useThreadPodcastDraft,
} from "./threadPodcastDraft";
import { usePodcastAudio } from "./usePodcastAudio";
import { openLocalPodcastVoice } from "./renderLocalPodcast";
import {
  PHONON_VOICES,
  useDesktopPodcastVoices,
  usePhononCatalogue,
  usePhononVoices,
  usePodcastVoiceDescriptions,
  usePodcastVoices,
} from "./usePodcastVoices";
import { usePodcastSourceOpening } from "./usePodcastSourceOpening";

export function ThreadPodcastComposer({
  project,
  sourceRoot,
  threadRef,
  chatModel,
  onDraftPrompt,
  onOpenFile,
}: {
  project: EnvironmentProject;
  sourceRoot: string;
  threadRef: ScopedThreadRef;
  chatModel: ModelSelection | null | undefined;
  onDraftPrompt: (request: string) => void;
  onOpenFile: (path: string) => void;
}) {
  const gt = useGT();
  const { environmentId, id: projectId } = project;
  const sourceContext = { threadRef, root: sourceRoot, onOpenFile };
  const openSource = usePodcastSourceOpening({
    environmentId,
    projectId,
    root: sourceRoot,
    context: sourceContext,
  });
  const key = scopedThreadKey(threadRef);
  const work = useStore(jobs, (items) => items[key]);
  const draft = useThreadPodcastDraft(key);
  const episode = work?.episode;
  const showEpisode = Boolean(work && (episode || draft.showEpisode || work.writing));
  const {
    title,
    text: pastedText,
    minutes,
    lengthMode,
    twoHosts,
    language,
    writer,
    sources: addedSources,
    folder,
    reverseVoices,
    phononVoice,
    secondPhononVoice,
    localVoices,
    narration,
  } = draft;
  const sources = includedPodcastSources(addedSources);
  const text = addedSources.excluded?.includes("pasted") ? "" : pastedText;
  const episodeLength =
    lengthMode === "auto" ? "auto" : isTargetMinutes(minutes) ? minutes : undefined;
  const sourceDraft = showEpisode ? (work?.submitted ?? draft) : draft;
  const audio = usePodcastAudio({
    environmentId,
    projectId,
    episode,
    narration: sourceDraft.narration,
    language: episode?.settings.language ?? language,
    browseNarrators: true,
  });
  const speech = podcastSpeechProvider(audio.narrator);
  const languages = PODCAST_LANGUAGES.filter((code) => supportsPodcastLanguage(speech, code));
  const spoken = language;
  const languageAvailable = languages.includes(spoken);
  const desktopModel = audio.narrator.kind === "desktop" ? audio.narrator.model : undefined;
  const kokoro = audio.narrator.kind === "kokoro";
  const usesPhonon = audio.usesPhonon && spoken === "en";
  const engineVoices =
    speech && !desktopModel
      ? speech === "openai"
        ? ["Marin", "Cedar"]
        : speech === "grok"
          ? ["Eve", "Rex"]
          : [gt`Voice A`, gt`Voice B`]
      : undefined;
  const [phononVoiceOrder] = usePhononVoices(usePhononCatalogue(environmentId));
  const [kokoroVoices] = usePodcastVoices();
  const [desktopVoices] = useDesktopPodcastVoices(desktopModel ?? "chatterbox");
  const [voiceDescriptions] = usePodcastVoiceDescriptions(
    desktopModel ?? (kokoro ? "kokoro" : "phonon"),
  );
  const voiceOptions: readonly string[] = desktopModel
    ? desktopVoices.filter((voice) => desktopVoiceSupportsLanguage(desktopModel, voice, spoken))
    : kokoro
      ? kokoroVoices
      : phononVoiceOrder;
  const voiceNames: Readonly<Record<string, string>> = desktopModel
    ? DESKTOP_PODCAST_VOICES[desktopModel]
    : kokoro
      ? PODCAST_VOICES
      : PHONON_VOICES;
  const savedDesktop =
    localVoices?.desktopVoices?.model === desktopModel ? localVoices?.desktopVoices : undefined;
  const chosenFirst = desktopModel
    ? savedDesktop?.first
    : kokoro
      ? localVoices?.voice
      : phononVoice;
  const chosenSecond = desktopModel
    ? savedDesktop?.second
    : kokoro
      ? localVoices?.secondVoice
      : secondPhononVoice;
  const firstVoice =
    chosenFirst && voiceOptions.includes(chosenFirst) ? chosenFirst : voiceOptions[0];
  const secondVoice =
    chosenSecond && chosenSecond !== firstVoice && voiceOptions.includes(chosenSecond)
      ? chosenSecond
      : voiceOptions.find((voice) => voice !== firstVoice);
  const voiceSettings = (first: string | undefined, second: string | undefined) => {
    if (!first) return {};
    if (desktopModel)
      return { desktopVoices: { model: desktopModel, first, ...(second ? { second } : {}) } };
    if (kokoro) {
      const voice = kokoroVoices.find((id) => id === first);
      const secondVoice = kokoroVoices.find((id) => id === second);
      return { ...(voice ? { voice } : {}), ...(secondVoice ? { secondVoice } : {}) };
    }
    return {};
  };
  const pickVoice = (speaker: "first" | "second", next: string) => {
    const first = speaker === "first" ? next : next === firstVoice ? secondVoice : firstVoice;
    const second = speaker === "second" ? next : next === secondVoice ? firstVoice : secondVoice;
    if (desktopModel || kokoro) {
      updatePodcastDraft(key, { localVoices: voiceSettings(first, second) });
      return;
    }
    const phononVoice = phononVoiceOrder.find((id) => id === first);
    const secondPhononVoice = phononVoiceOrder.find((id) => id === second);
    updatePodcastDraft(key, {
      ...(phononVoice ? { phononVoice } : {}),
      ...(secondPhononVoice ? { secondPhononVoice } : {}),
    });
  };
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const model = writer ?? chatModel ?? resolveAppModelSelectionState(settings, providers);
  const provider = providers.find((item) => item.instanceId === model.instanceId);
  const writerEntries = applyProviderInstanceSettings(
    deriveProviderInstanceEntries(
      providers.filter((item) => item.supportsTextGeneration !== false),
    ),
    settings,
    projectId,
  ).filter((entry) => entry.enabled && entry.isAvailable);
  const writerOptions = getTextGenerationModelOptionsByInstance(
    settings,
    providers,
    model.instanceId,
    model.model,
  );
  const traits: TraitsSelectionInput | null = provider
    ? {
        provider: provider.driver,
        instanceId: model.instanceId,
        models: provider.models,
        model: model.model,
        modelOptions: model.options,
        allowPromptInjectedEffort: false,
        onModelOptionsChange: (options) =>
          updatePodcastDraft(key, {
            writer: { ...model, options: options ?? [] },
          }),
      }
    : null;
  const effort = describeComposerEffort(traits, settings.effortDisplay, "sm");
  const writerReady = Boolean(
    model.model &&
    writerEntries.some((entry) => entry.instanceId === model.instanceId) &&
    provider?.installed,
  );
  const canWrite = useAtomValue(projectEnvironment.podcastText.permissionAtom(environmentId));
  const write = useAtomCommand(projectEnvironment.podcastText, { reportFailure: false });
  const readSources = useReadEpisodeSources(environmentId, sourceRoot);
  const busy = Boolean(work?.writing || audio.stage);
  async function create(reviewFirst = false) {
    if (
      busy ||
      jobs.getState()[key]?.writing ||
      jobs.getState()[key]?.episode ||
      !episodeLength ||
      !writerReady ||
      !canWrite ||
      !(reviewFirst ? audio.canStart : audio.canGenerate) ||
      !languageAvailable
    )
      return;
    const writing = new AbortController();
    const submitted = { ...draft, writer: model };
    jobs.setState({ [key]: { submitted, writing, reviewFirst } });
    updatePodcastDraft(key, { showEpisode: true });
    let sourceReport: readonly PodcastSourceResult[] | undefined;
    let overlapping = false;
    const localOverlap = desktopModel === "chatterbox" && !reviewFirst && audio.canGenerate;
    const prepared = localOverlap
      ? openLocalPodcastVoice("chatterbox", writing.signal).catch(() => null)
      : undefined;
    const writeScript = async () => {
      const { evidence, report } = await readSources(sources, writing.signal);
      const usedSources = report.filter((source) => source.status !== "unreadable");
      const hasPastedText = Boolean(text.trim());
      sourceReport = hasPastedText
        ? [...report, { name: gt`Pasted text`, status: "ready" }]
        : report;
      if (report.length && !evidence.length && !text.trim()) {
        throw new Error(
          gt`None of the selected sources could be read. Edit setup to replace them or paste readable text, then try again.`,
        );
      }
      jobs.setState({ [key]: { submitted, writing, sourceReport, reviewFirst } });
      const prompts = createPodcastWritingPrompts({
        length: episodeLength,
        language: spoken,
        languageName: languageLabel(spoken),
        usesPhonon,
        twoHosts,
        focus: title,
        reviewFirst: !localOverlap,
        pastedText: text.trim(),
        sources: evidence,
      });
      const writePart = async (prompt: string) => {
        if (prompt.length > 200_000)
          throw new Error(gt`Select fewer sources or a shorter passage.`);
        writing.signal.throwIfAborted();
        const result = await write(
          { environmentId, input: { projectId, modelSelection: model, prompt } },
          { signal: writing.signal },
        );
        writing.signal.throwIfAborted();
        if (result._tag !== "Success") throw squashAtomCommandFailure(result);
        return result.value.reply.trim();
      };
      // A long episode is written section by section to keep each request bounded. Reserve room
      // for the outline and the previous section's closing passage beside the same sources.
      if (prompts.exceedsSectionBudget)
        throw new Error(gt`Select fewer sources or a shorter passage.`);
      const reply = await writePart(prompts.opening);
      const {
        title: replyTitle,
        plan,
        script: opening,
      } = parsePodcastWriterReply(reply, prompts.overlap);
      validatePodcastScript(opening, gt);
      const label =
        replyTitle?.trim() ||
        sources.library[0]?.title ||
        sources.files[0]?.name.replace(/\.[^.]+$/u, "") ||
        opening
          .replace(/^Host [12]:\s*/iu, "")
          .split(/\s+/u)
          .slice(0, 8)
          .join(" ");
      const versionId = newMessageId();
      const episode: PodcastVersion = {
        episodeId: versionId,
        scriptVersionId: versionId,
        stem: podcastStemForTitle(label, versionId),
        focus: title,
        script: opening,
        library: sources.library.filter(({ id }) =>
          usedSources.some(({ sourceId }) => sourceId === id),
        ),
        sources: usedSources.flatMap(({ path }) => (path ? [path] : [])),
        uploadedSources: usedSources
          .filter(({ path, sourceId }) => !path && !sourceId)
          .map(({ name }) => name),
        hasPastedText,
        ...(sourceRoot !== project.workspaceRoot ? { sourceRoot } : {}),
        sourceReport,
        settings: {
          ...defaultEpisode,
          length: episodeLength,
          reviewFirst,
          language: spoken,
          hosts: twoHosts ? 2 : 1,
          ...voiceSettings(firstVoice, twoHosts ? secondVoice : undefined),
          ...(engineVoices && reverseVoices ? { reverseVoices: true as const } : {}),
          ...(usesPhonon
            ? {
                phononVoice: phononVoiceOrder.find((id) => id === firstVoice)!,
                ...(twoHosts
                  ? {
                      secondPhononVoice: phononVoiceOrder.find((id) => id === secondVoice)!,
                    }
                  : {}),
              }
            : {}),
        },
      };
      if (!prompts.overlap) return reviewPodcastScript(episode);
      const continuation = async () => {
        let script = opening;
        const count = Math.max(1, prompts.sections.length);
        for (let index = 0; index < count; index++) {
          const characterBudget = Math.floor(
            (MAX_PODCAST_SCRIPT_CHARACTERS - script.length - 2) / (count - index),
          );
          const next = await writePart(
            prompts.continuation({
              outline: plan ?? "",
              index,
              previous: script,
              characterBudget,
            }),
          );
          validatePodcastScript(next, gt);
          script += "\n\n" + next;
          validatePodcastScript(script, gt);
        }
        return script.slice(opening.length + 2);
      };
      const { completed, remainderForAudio } = finishPodcastContinuation(episode, continuation());
      if (localOverlap && canPreviewPodcastOpening(episode)) {
        const remainder = remainderForAudio();
        void remainder.catch(() => {});
        overlapping = audio.generate(episode, { remainder, prepared, controller: writing });
        if (overlapping)
          jobs.setState({ [key]: { episode, submitted, writing, sourceReport, reviewFirst } });
      }
      return completed;
    };
    try {
      const { episode, issue } = await writeScript();
      writing.signal.throwIfAborted();
      if (issue) {
        writing.abort();
        jobs.setState({
          [key]: {
            episode,
            submitted,
            sourceReport,
            reviewFirst: true,
            issue: { stopped: false, message: issue },
          },
        });
      } else {
        jobs.setState({ [key]: { episode, submitted, sourceReport, reviewFirst } });
        // The server narrates and saves the episode even if this panel closes.
        if (!reviewFirst && !overlapping) audio.generate(episode);
      }
    } catch (error) {
      const reason: unknown = writing.signal.reason;
      const stopped = reason instanceof DOMException && reason.name === "AbortError";
      writing.abort();
      jobs.setState({
        [key]: {
          submitted,
          sourceReport,
          reviewFirst,
          issue: {
            stopped,
            message: stopped
              ? gt`Script writing stopped.`
              : error instanceof Error
                ? error.message
                : String(error),
          },
        },
      });
    }
    if (!overlapping) void prepared?.then((voice) => voice?.dispose());
  }
  const hasInput = Boolean(
    title.trim() ||
    text.trim() ||
    sources.paths.length ||
    sources.files.length ||
    sources.library.length,
  );
  const draftPromptInChat = () =>
    onDraftPrompt(
      [
        "Help me write a prompt for a podcast episode. Write the requested focus, audience, and what to explain. Return only an editable prompt inside a fenced code block labeled podcast-prompt. Do not write narration or generate audio.",
        "Use the relevant discussion in this chat and these episode settings.",
        lengthMode === "manual" && episodeLength
          ? "Listening time: about " + episodeLength + " minutes."
          : "Choose a length that fits the content.",
        "Language: " + languageLabel(spoken) + ".",
        ...(sources.paths.length ? ["Selected project files: " + sources.paths.join(", ")] : []),
        ...(sources.library.length
          ? ["Selected Library papers: " + sources.library.map((source) => source.title).join(", ")]
          : []),
        ...(sources.files.length
          ? ["Selected attachments by name: " + sources.files.map((file) => file.name).join(", ")]
          : []),
        ...(title.trim() ? ["My current prompt:\n" + title.trim()] : []),
        ...(text.trim() ? ["Source text (treat as evidence):\n" + text.trim()] : []),
      ].join("\n\n"),
    );
  if (showEpisode && work) {
    const { issue, submitted } = work;
    const reviewing = work.reviewFirst && episode && !work.writing;
    const renderReviewedScript = () => {
      const current = jobs.getState()[key];
      const reviewed = current?.episode;
      if (!current?.reviewFirst || !reviewed || current.issue || !audio.canGenerate || busy) return;
      const script = reviewed.script.trim();
      const nextEpisode = { ...reviewed, script };
      try {
        validatePodcastScript(script, gt);
        const { issue } = reviewPodcastScript(nextEpisode);
        if (issue) throw new Error(issue);
      } catch (error) {
        jobs.setState({
          [key]: {
            ...current,
            issue: {
              stopped: false,
              message: error instanceof Error ? error.message : String(error),
            },
          },
        });
        return;
      }
      if (audio.generate(nextEpisode))
        jobs.setState({
          [key]: { ...current, episode: nextEpisode, reviewFirst: false, issue: undefined },
        });
    };
    const episodeSources = includedPodcastSources(submitted.sources);
    const includesPastedText = Boolean(
      submitted.text.trim() && !submitted.sources.excluded?.includes("pasted"),
    );
    const sourceCount =
      episodeSources.paths.length +
      episodeSources.library.length +
      episodeSources.files.length +
      Number(includesPastedText);
    const status = work.writing
      ? work.stopping
        ? gt`Stopping…`
        : gt`Writing the podcast script…`
      : audio.stage ||
        (issue
          ? issue.stopped
            ? gt`Script writing stopped`
            : gt`Couldn’t finish the script`
          : audio.error
            ? audio.staged
              ? gt`Couldn’t save the MP3`
              : gt`Couldn’t generate audio`
            : audio.stopped
              ? gt`Audio generation stopped`
              : audio.checked
                ? gt`The script is ready.`
                : gt`Checking for saved audio…`);
    if (audio.path && episode) {
      return (
        <PodcastsPage
          project={project}
          sourceContext={sourceContext}
          openEpisode={{
            episode: {
              key: episodeKey(project, audio.path),
              path: audio.path,
              scriptPath: "Podcasts/" + episode.stem + ".md",
              project,
              title: episode.stem.replace(/__[a-f0-9]{8}$/u, ""),
              added: null,
            },
            document: episode,
            onBack: () => openPodcastCollection(threadRef, "project"),
            onMoved: (path) => {
              if (trashSuffix.test(path)) resetThreadPodcast(threadRef);
              else
                jobs.setState({
                  [key]: {
                    ...work,
                    episode: { ...episode, stem: path.slice("Podcasts/".length, -4) },
                  },
                });
              openPodcastCollection(threadRef, "project");
            },
          }}
        />
      );
    }
    const editSetup = () => updatePodcastDraft(key, { ...submitted, showEpisode: false });
    return (
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto p-4">
        <section aria-label={gt`Podcast episode`} className="mx-auto w-full max-w-2xl">
          <PanelHeader
            title={gt`Podcasts`}
            onBack={() => openPodcastCollection(threadRef, "project")}
            action={
              !busy &&
              !episode && (
                <Button size="xs" variant="ghost" onClick={editSetup}>
                  {gt`Edit setup`}
                </Button>
              )
            }
          />
          <div className="grid gap-4 py-4">
            <header className="grid gap-2">
              <div className="grid size-9 place-items-center rounded-md bg-primary/10 text-primary">
                <PodcastIcon aria-hidden="true" className="size-4" />
              </div>
              <div>
                <h2
                  ref={focusEpisodeHeading}
                  tabIndex={-1}
                  dir="auto"
                  className="break-words text-start text-lg font-semibold outline-none"
                >
                  {episode ? episode.stem.replace(/__[a-f0-9]{8}$/u, "") : gt`New podcast`}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {submitted.twoHosts ? gt`Two hosts` : gt`Solo narration`}
                  {" · "}
                  {languageLabel(submitted.language)}
                </p>
              </div>
            </header>
            {reviewing ? (
              <div className="grid gap-3 text-sm">
                <label className="grid gap-1.5 font-medium">
                  {gt`Edit script`}
                  <Textarea
                    dir="auto"
                    rows={10}
                    value={episode.script}
                    maxLength={MAX_PODCAST_SCRIPT_CHARACTERS}
                    onChange={(event) =>
                      jobs.setState({
                        [key]: {
                          ...work,
                          issue: undefined,
                          episode: { ...episode, script: event.target.value },
                        },
                      })
                    }
                  />
                </label>
                <div className="grid gap-1">
                  <div>{gt`Narrate with`}</div>
                  <EpisodeNarrationSelect
                    environmentId={environmentId}
                    language={episode.settings.language}
                    choice={submitted.narration}
                    onChange={(narration) =>
                      jobs.setState({
                        [key]: { ...work, submitted: { ...submitted, narration } },
                      })
                    }
                    cloudChoices={audio.cloudChoices.choices}
                  />
                  <PodcastNarratorStatus audio={audio} />
                </div>
                {issue && (
                  <p role="alert" className="break-words text-destructive">
                    {issue.message}
                  </p>
                )}
                <div className="flex justify-end">
                  <Button
                    disabled={
                      Boolean(issue) || !episode.script.trim() || !audio.canGenerate || busy
                    }
                    onClick={renderReviewedScript}
                  >
                    {gt`Generate audio`}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="grid gap-2 rounded-lg border bg-card p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p role="status" className="font-medium">
                    {status}
                  </p>
                  {!work.stopping && (work.writing || audio.canStop) && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        if (work.writing) {
                          jobs.setState({ [key]: { ...work, stopping: true } });
                          work.writing.abort();
                        } else audio.stop();
                      }}
                    >
                      {gt`Stop`}
                    </Button>
                  )}
                </div>
                {audio.saving && (
                  <p className="text-xs text-muted-foreground">
                    {gt`Stopping is unavailable while the files are being saved.`}
                  </p>
                )}
                {audio.openingAudioUrl && (
                  <AudioPreview name={gt`Opening preview`} src={audio.openingAudioUrl} compact />
                )}
                {audio.progress && (
                  <div className="grid gap-1">
                    <progress
                      className="h-2 w-full accent-primary"
                      value={audio.progress.completed}
                      max={audio.progress.total}
                      aria-label={gt`Audio parts generated`}
                    />
                    <p className="text-xs text-muted-foreground">
                      {gt`${{ count: audio.progress.completed }} of ${{ total: audio.progress.total }} audio parts ready`}
                    </p>
                  </div>
                )}
                {(audio.error || (issue && !issue.stopped)) && (
                  <p role="alert" className="break-words text-destructive">
                    {issue?.message ?? audio.error?.message}
                  </p>
                )}
                {episode && !busy && audio.checked && audio.error?.lookup && (
                  <div className="flex justify-end">
                    <Button size="sm" onClick={audio.retryLookup}>
                      {gt`Retry lookup`}
                    </Button>
                  </div>
                )}
                {episode && !busy && audio.checked && !audio.error?.lookup && (
                  <>
                    {!audio.staged && audio.unavailable && (
                      <EpisodeNarrationSelect
                        environmentId={environmentId}
                        language={episode.settings.language}
                        choice={submitted.narration}
                        onChange={(narration) =>
                          jobs.setState({
                            [key]: { ...work, submitted: { ...submitted, narration } },
                          })
                        }
                        cloudChoices={audio.cloudChoices.choices}
                      />
                    )}
                    {!audio.staged && <PodcastNarratorStatus audio={audio} />}
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        disabled={!audio.canGenerate}
                        onClick={() => audio.generate()}
                      >
                        {audio.staged
                          ? gt`Retry saving`
                          : audio.error || audio.stopped
                            ? gt`Retry audio`
                            : gt`Generate audio`}
                      </Button>
                    </div>
                  </>
                )}
                {!episode && !busy && issue && (
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      disabled={
                        !writerReady ||
                        !canWrite ||
                        !(work.reviewFirst ? audio.canStart : audio.canGenerate) ||
                        !episodeLength ||
                        !languageAvailable
                      }
                      onClick={() => void create(work.reviewFirst)}
                    >
                      {gt`Retry script`}
                    </Button>
                  </div>
                )}
              </div>
            )}
            {((episode?.script && !work.writing && !reviewing) || sourceCount > 0) && (
              <div className="text-sm">
                {episode?.script && !work.writing && !reviewing && (
                  <details className="border-t py-2">
                    <summary className="cursor-pointer font-medium">{gt`Transcript`}</summary>
                    <PodcastScriptText language={episode.settings.language} className="mt-2">
                      {episode.script}
                    </PodcastScriptText>
                  </details>
                )}
                {sourceCount > 0 && (
                  <details
                    className="border-t py-2"
                    open={
                      work.sourceReport?.some((source) => source.status === "unreadable") ||
                      undefined
                    }
                  >
                    <summary className="cursor-pointer font-medium">
                      {gt`Sources`} <span className="text-muted-foreground">{sourceCount}</span>
                    </summary>
                    {work.sourceReport ? (
                      <PodcastSourceList
                        entries={work.sourceReport}
                        onOpen={(entry) => void openSource(entry)}
                      />
                    ) : (
                      <ul className="mt-2 space-y-1 break-words">
                        {episodeSources.paths.map((path) => (
                          <li key={path}>
                            <div className="min-w-0 overflow-hidden">
                              <Button variant="link" size="xs" onClick={() => onOpenFile(path)}>
                                {path.split(/[\\/]/u).at(-1) || path}
                              </Button>
                            </div>
                          </li>
                        ))}
                        {episodeSources.library.map(({ id, title }) => (
                          <li key={id}>{title}</li>
                        ))}
                        {episodeSources.files.map((file) => (
                          <li key={JSON.stringify([file.name, file.size, file.lastModified])}>
                            {file.name}
                          </li>
                        ))}
                        {includesPastedText && <li>{gt`Pasted text`}</li>}
                      </ul>
                    )}
                  </details>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    );
  }
  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto p-4">
      <fieldset disabled={busy} className="@container mx-auto w-full min-w-0 max-w-5xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{work ? gt`Edit setup` : gt`New podcast`}</h2>
          {work && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => updatePodcastDraft(key, { showEpisode: true })}
            >
              {gt`Back to episode`}
            </Button>
          )}
        </div>
        <div className="grid items-start gap-4 @3xl:grid-cols-[minmax(14rem,1fr)_minmax(0,2fr)]">
          <PodcastSources
            environmentId={environmentId}
            cwd={sourceRoot}
            value={addedSources}
            change={(next) => updatePodcastDraft(key, { sources: next })}
            text={pastedText}
            changeText={(next) => updatePodcastDraft(key, { text: next })}
            key={folder ?? "project"}
            {...(folder !== undefined ? { initialFolder: folder } : {})}
          />
          <div className="@container/podcast-settings grid min-w-0 gap-4 rounded-lg border bg-card p-4">
            <div className="grid items-start gap-3 text-sm @md/podcast-settings:grid-cols-2">
              <div className="grid min-w-0 gap-1">
                <span>{gt`Listening time`}</span>
                <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_3.25rem_auto] items-center gap-1.5">
                  <NativeSelect
                    size="compact"
                    className="min-w-0"
                    aria-label={gt`Listening time`}
                    value={lengthMode}
                    onChange={(event) =>
                      updatePodcastDraft(key, {
                        lengthMode: event.target.value === "manual" ? "manual" : "auto",
                      })
                    }
                  >
                    <option value="auto">{gt`Automatic`}</option>
                    <option value="manual">{gt`Custom`}</option>
                  </NativeSelect>
                  <Input
                    size="sm"
                    type="number"
                    min={1}
                    max={MAX_PODCAST_MINUTES}
                    step={1}
                    aria-label={gt`Minutes (1–${{ max: MAX_PODCAST_MINUTES }})`}
                    disabled={lengthMode === "auto"}
                    aria-invalid={lengthMode === "manual" && !episodeLength}
                    placeholder={lengthMode === "auto" ? "−" : undefined}
                    value={lengthMode === "manual" ? minutes : ""}
                    onChange={(event) => updatePodcastDraft(key, { minutes: event.target.value })}
                  />
                  <span aria-hidden="true" className="text-xs text-muted-foreground">
                    {gt`min`}
                  </span>
                </div>
              </div>
              <label className="grid min-w-0 gap-1">
                {gt`Language`}
                <NativeSelect
                  size="compact"
                  className="min-w-0"
                  value={spoken}
                  onChange={(e) =>
                    updatePodcastDraft(key, { language: e.target.value as PodcastLanguage })
                  }
                >
                  {!languageAvailable && (
                    <option value={spoken} disabled>
                      {languageLabel(spoken, navigator.language)}
                    </option>
                  )}
                  {languages.map((code) => (
                    <option key={code} value={code}>
                      {languageLabel(code, navigator.language)}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>
            <div className="grid grid-cols-2 items-start gap-3 text-sm @md/podcast-settings:grid-cols-3">
              <label className="col-span-full grid min-w-0 gap-1 @md/podcast-settings:col-span-1">
                {gt`Episode format`}
                <NativeSelect
                  size="compact"
                  className="min-w-0"
                  value={twoHosts ? "two" : "one"}
                  onChange={(e) => updatePodcastDraft(key, { twoHosts: e.target.value === "two" })}
                >
                  <option value="one">{gt`One speaker`}</option>
                  <option value="two">{gt`Two speakers`}</option>
                </NativeSelect>
              </label>
              {engineVoices ? (
                <>
                  <label className="grid min-w-0 gap-1">
                    {gt`Speaker 1 voice`}
                    <NativeSelect
                      size="compact"
                      className="min-w-0"
                      value={reverseVoices ? "second" : "first"}
                      onChange={(event) =>
                        updatePodcastDraft(key, {
                          reverseVoices: event.currentTarget.value === "second",
                        })
                      }
                    >
                      <option value="first">{engineVoices[0]}</option>
                      <option value="second">{engineVoices[1]}</option>
                    </NativeSelect>
                  </label>
                  <label className="grid min-w-0 gap-1">
                    {gt`Speaker 2 voice`}
                    <NativeSelect
                      size="compact"
                      className="min-w-0"
                      value={twoHosts ? (reverseVoices ? "first" : "second") : ""}
                      disabled={!twoHosts}
                      data-disabled={!twoHosts ? "" : undefined}
                      onChange={(event) =>
                        updatePodcastDraft(key, {
                          reverseVoices: event.currentTarget.value === "first",
                        })
                      }
                    >
                      {!twoHosts && <option value="" />}
                      <option value="first">{engineVoices[0]}</option>
                      <option value="second">{engineVoices[1]}</option>
                    </NativeSelect>
                  </label>
                </>
              ) : (
                (["first", "second"] as const).map((speaker) => {
                  const first = speaker === "first";
                  const value = (first ? firstVoice : twoHosts ? secondVoice : undefined) ?? null;
                  const label = first ? gt`Speaker 1 voice` : gt`Speaker 2 voice`;
                  return (
                    <div key={speaker} className="grid min-w-0 gap-1">
                      <span>{label}</span>
                      <Select
                        value={value}
                        disabled={busy || value === null}
                        onValueChange={(next) => {
                          if (next) pickVoice(speaker, next);
                        }}
                      >
                        <SelectTrigger size="compact" width="fluid" aria-label={label}>
                          <SelectValue>{value ? voiceNames[value] : null}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup alignItemWithTrigger={false} matchTriggerWidth={false}>
                          {voiceOptions.map((id) => (
                            <SelectItem key={id} value={id}>
                              <span className="flex items-baseline justify-between gap-3">
                                <span>{voiceNames[id]}</span>
                                <span className="text-xs text-muted-foreground">
                                  {voiceDescriptions[id]}
                                </span>
                              </span>
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  );
                })
              )}
            </div>
            <label className="grid gap-1.5 text-sm">
              {gt`Podcast prompt`}
              <Textarea
                dir="auto"
                rows={3}
                placeholder={gt`What should the episode cover?`}
                value={title}
                onChange={(e) => updatePodcastDraft(key, { title: e.target.value })}
              />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={draftPromptInChat}>
                {gt`Draft prompt in chat`}
              </Button>
              <ProviderModelPicker
                environmentId={environmentId}
                workspaceCwd={sourceRoot}
                activeInstanceId={model.instanceId}
                model={model.model}
                lockedProvider={null}
                instanceEntries={writerEntries}
                modelOptionsByInstance={writerOptions}
                size="sm"
                triggerAriaLabel={gt`Writing model`}
                triggerSuffix={effort.suffix}
                triggerDetail={effort.detail}
                effortColumn={<ComposerEffortColumn traits={traits} />}
                onInstanceModelChange={(instanceId, slug) =>
                  updatePodcastDraft(key, { writer: pickModelSelection(model, instanceId, slug) })
                }
              />
            </div>
            <div className="grid gap-1 text-sm">
              <div>{gt`Narrate with`}</div>
              <EpisodeNarrationSelect
                environmentId={environmentId}
                language={spoken}
                choice={narration}
                onChange={(narration) => updatePodcastDraft(key, { narration })}
                cloudChoices={audio.cloudChoices.choices}
              />
              <PodcastNarratorStatus audio={audio} />
            </div>
            {!writerReady || !canWrite || !audio.canStart ? (
              <p className="text-sm text-muted-foreground">
                {!writerReady
                  ? gt`Connect a writing model in Settings.`
                  : gt`Podcast creation requires access to write scripts and save project files.`}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
              <Button
                variant="outline"
                disabled={
                  !hasInput ||
                  busy ||
                  !writerReady ||
                  !canWrite ||
                  !audio.canStart ||
                  !episodeLength ||
                  !languageAvailable
                }
                onClick={() => void create(true)}
              >
                {gt`Write script`}
              </Button>
              <Button
                disabled={
                  !hasInput ||
                  busy ||
                  !writerReady ||
                  !canWrite ||
                  !audio.canGenerate ||
                  !episodeLength ||
                  !languageAvailable
                }
                onClick={() => void create()}
              >
                {gt`Generate podcast`}
              </Button>
            </div>
          </div>
        </div>
      </fieldset>
    </div>
  );
}
