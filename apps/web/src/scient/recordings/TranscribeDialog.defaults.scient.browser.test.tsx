import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import lectureVideoUrl from "../../../test/fixtures/recording-lecture.mp4?url";
import "../../index.css";
import type { ServerProvider, ServerSettings } from "@t3tools/contracts";
import { TranscribeDialog } from "./TranscribeDialog";

const fixtures = vi.hoisted(() => {
  const job = {
    id: "2026-11-22-lecture-12345678",
    source: "/class/Lecture 4.mp4",
    input: { size: 29000 },
    settings: { engine: "local", model: "local", language: "he" },
  };
  return {
    prepared: null as object | null,
    providers: (): readonly ServerProvider[] => [],
    recordingDefaults: (): ServerSettings["recordingDefaults"] => undefined,
    job,
    projects: [
      { id: "class", environmentId: "test", workspaceRoot: "/class", title: "Quantum course" },
    ],
    command: vi.fn(),
    consent: vi.fn(),
    makeNotes: vi.fn(),
    addFiles: vi.fn(),
    setPrompt: vi.fn(),
    newThread: vi.fn(async () => ({ draftId: "recording-draft", threadId: "recording-thread" })),
    linkThread: vi.fn(),
    readThread: vi.fn(),
    openPanel: vi.fn(),
    maximize: vi.fn(),
    setMaximized: vi.fn(),
    importFile: vi.fn(),
  };
});

vi.mock("../../rpc/transcription", () => ({
  transcriptionCommand: fixtures.command,
  consentToTranscriptionEngine: fixtures.consent,
  listRecordingThreads: async () => [],
  listRecordingNotes: async () => [],
  makeRecordingNotes: fixtures.makeNotes,
  linkRecordingThread: fixtures.linkThread,
}));
vi.mock("../../rightPanelStore", () => ({
  useRightPanelStore: {
    getState: () => ({
      openFile: vi.fn(),
      openScient: fixtures.openPanel,
      requestMaximize: fixtures.maximize,
      setMaximized: fixtures.setMaximized,
    }),
  },
}));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useNewThreadHandler: () => fixtures.newThread,
}));
vi.mock("../../composerDraftStore", async () => {
  const Schema = await import("effect/Schema");
  return {
    DraftId: Schema.String.pipe(Schema.brand("DraftId")),
    useComposerDraftStore: {
      getState: () => ({
        addFiles: fixtures.addFiles,
        getDraftIdByRef: () => "recording-draft",
        getDraftThreadByRef: () => null,
        getComposerDraft: () => undefined,
        setPrompt: fixtures.setPrompt,
      }),
    },
  };
});
vi.mock("../../components/chat/composerAttachmentFiles", () => ({
  composerFileAttachmentMimeType: (file: File) => file.type,
}));
vi.mock("../../hooks/useSettings", () => ({
  usePrimarySettings: (
    select: (settings: { recordingDefaults: ServerSettings["recordingDefaults"] }) => unknown,
  ) => select({ recordingDefaults: fixtures.recordingDefaults() }),
  useClientSettings: (select: (settings: { contentDirection: string }) => unknown) =>
    select({ contentDirection: "auto" }),
}));
vi.mock("../../speech/runEnvironmentSpeech", () => ({ runEnvironmentSpeech: vi.fn() }));
vi.mock("@t3tools/client-runtime/voice-input", () => ({
  downloadEnvironmentSpeechModel: vi.fn((_prepared: unknown, id: string) => ({ download: id })),
  getEnvironmentSpeechModels: vi.fn(() => ({ list: true })),
}));
vi.mock("./CorrectionModelPicker", () => ({
  CorrectionModelPicker: ({
    selection,
    onChange,
    label,
  }: {
    selection?: { model: string };
    label?: string;
    onChange: (model: { instanceId: string; model: string }) => void;
  }) => (
    <button
      type="button"
      onClick={() => onChange({ instanceId: "test-text", model: "Test text model" })}
    >
      {selection?.model ?? label ?? "Choose correction model"}
    </button>
  ),
}));
vi.mock("./copyRecording", () => ({ copyRecording: {} }));
vi.mock("./serverPlatform", () => ({ useRecycleBin: () => false }));
vi.mock("../transcription/WordsPanel", () => ({
  ProjectWordsEditor: ({ projectId }: { projectId: string }) => <p>Words of {projectId}</p>,
}));
vi.mock("../../state/entities", () => ({
  readThreadShell: fixtures.readThread,
  useProjects: () => fixtures.projects,
}));
vi.mock("../../state/environments", () => ({
  useEnvironmentProviders: () => new Map([["test", fixtures.providers()]]),
  usePrimaryEnvironmentId: () => "test",
  readPrimaryEnvironmentId: () => "test",
  useEnvironmentHttpBaseUrl: () => window.location.origin,
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
  readPreparedConnection: () => fixtures.prepared,
}));
vi.mock("../../state/assets", () => ({ assetEnvironment: {} }));
vi.mock("../../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => async () => ({
    _tag: "Success",
    value: { relativeUrl: lectureVideoUrl },
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => fixtures.importFile }));

it("starts a recording with the saved language-specific engine selected in Settings", async () => {
  using _defaults = vi.spyOn(fixtures, "recordingDefaults").mockReturnValue({
    models: {},
    engines: { auto: { kind: "cloud", engineId: "saved-cloud" } },
    correction: "off",
    notify: true,
  });
  fixtures.command.mockImplementation(async (action: string) => {
    if (action === "inventory")
      return {
        local: [
          {
            id: "local",
            name: "Local model",
            installed: true,
            secondsPer30s: { accelerated: null },
          },
        ],
        recommendations: { auto: { id: "local", installed: true } },
        chatgpt: { enabled: false, signedIn: false },
        cloud: [{ id: "saved-cloud", model: "Saved cloud model", provider: "openrouter" }],
      };
    if (action === "sample-language") return { detectedLanguage: null };
    if (action === "discover-subtitles") return { tracks: [], sidecars: [] };
    return [];
  });
  await using screen = await render(
    <TranscribeDialog
      project="/class"
      source={fixtures.job.source}
      title="Lecture"
      onClose={() => {}}
      onStart={() => {}}
    />,
  );
  await expect.element(screen.getByRole("radio", { name: /Saved cloud model/ })).toBeChecked();
  await screen.getByRole("button", { name: "Transcribe", exact: true }).click();
  expect(fixtures.command).toHaveBeenCalledWith(
    "start",
    "/class",
    expect.objectContaining({
      engine: "cloud",
      model: "Saved cloud model",
      cloudEngineId: "saved-cloud",
    }),
  );
});

it("offers a ChatGPT model that hears audio, with speaker names, and starts it", async () => {
  using _providers = vi.spyOn(fixtures, "providers").mockReturnValue([
    {
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      auth: { status: "authenticated", type: "chatgpt" },
      models: [
        { slug: "synthetic-text", name: "Synthetic text", isCustom: false },
        {
          slug: "synthetic-audio",
          name: "Synthetic audio",
          isCustom: false,
          supportsAudioInput: true,
        },
      ],
    } as unknown as ServerProvider,
  ]);
  fixtures.command.mockImplementation(async (action: string) => {
    if (action === "inventory")
      return {
        local: ["a", "b", "c"].map((id) => ({
          id,
          name: `Local ${id}`,
          installed: true,
          secondsPer30s: { accelerated: null },
        })),
        recommendations: { auto: { id: "a", installed: true } },
        chatgpt: { enabled: true, signedIn: true },
        cloud: [],
      };
    if (action === "sample-language") return { detectedLanguage: null };
    if (action === "discover-subtitles") return { tracks: [], sidecars: [] };
    return [];
  });
  await using screen = await render(
    <TranscribeDialog
      project="/class"
      source={fixtures.job.source}
      title="Lecture"
      onClose={() => {}}
      onStart={() => {}}
    />,
  );
  await expect.element(screen.getByRole("radio", { name: "Local a" })).toBeChecked();
  expect(screen.getByText("Synthetic text").query()).toBeNull();
  await expect.element(screen.getByText("Identifies speakers", { exact: false })).toBeVisible();
  await screen.getByRole("radio", { name: "Synthetic audio" }).click();
  await screen.getByRole("button", { name: "Transcribe", exact: true }).click();
  expect(fixtures.command).toHaveBeenCalledWith(
    "start",
    "/class",
    expect.objectContaining({
      engine: "chatgpt",
      model: "synthetic-audio",
      providerInstanceId: "codex",
    }),
  );
});
