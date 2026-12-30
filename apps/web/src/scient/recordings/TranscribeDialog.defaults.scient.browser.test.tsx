import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import lectureVideoUrl from "../../../test/fixtures/recording-lecture.mp4?url";
import "../../index.css";
import { scientRecordingSurface } from "../rightPanel/surfaces";
import { ImportTranscriptDialog } from "./ImportTranscriptDialog";
import RecordingPanel from "./RecordingPanel";
import { TranscribeDialog } from "./TranscribeDialog";
import type { Project } from "./recordingTypes";

const fixtures = vi.hoisted(() => {
  const job = {
    id: "2026-11-22-lecture-12345678",
    source: "/class/Lecture 4.mp4",
    input: { size: 29000 },
    settings: { engine: "local", model: "local", language: "he" },
  };
  return {
    prepared: null as object | null,
    recordingDefaults: (): ServerSettings["recordingDefaults"] => undefined,
    job,
    projects: (): readonly Project[] => [project],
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

const project: Project = {
  id: ProjectId.make("class"),
  environmentId: EnvironmentId.make("test"),
  title: "Quantum course",
  workspaceRoot: "/class",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-03-01T00:00:00.000Z",
  updatedAt: "2026-03-01T00:00:00.000Z",
  scripts: [],
};
const { source } = fixtures.job;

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
  useProjects: () => fixtures.projects(),
}));
vi.mock("../../state/environments", () => ({
  useEnvironmentProviders: () => new Map(),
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

it("waits for a project when importing a transcript from All projects", async () => {
  const file = new File(["1\n00:00:00,000 --> 00:00:01,000\nHello"], "Lecture.srt");
  const path = "/class/Lecture.srt";
  const copy = vi.fn(async () => path);
  const imported = vi.fn();
  fixtures.command
    .mockReset()
    .mockResolvedValueOnce({ local: [{ id: "local", installed: true }] })
    .mockResolvedValueOnce({ assessment: { quality: null } });
  await using _screen = await render(
    <ImportTranscriptDialog
      file={file}
      projects={[project]}
      media={[{ project, source }]}
      copy={copy}
      onClose={vi.fn()}
      onImported={imported}
    />,
  );
  const submit = page.getByRole("button", { name: "Import transcript" });
  await expect.element(submit).toBeDisabled();
  expect(copy).not.toHaveBeenCalled();
  expect(fixtures.command).not.toHaveBeenCalled();
  await page.getByRole("combobox", { name: "Project" }).click();
  await page.getByRole("option", { name: "Quantum course" }).click();
  await expect.element(submit).toBeEnabled();
  await page.getByRole("combobox", { name: "Matching recording" }).click();
  await page.getByRole("option", { name: "Lecture 4.mp4" }).click();
  await page.getByRole("button", { name: "Check quality" }).click();
  await expect.element(submit).toBeEnabled();
  await submit.click();
  await vi.waitFor(() => expect(imported).toHaveBeenCalledOnce());
  expect(copy).toHaveBeenCalledWith(file, project);
  expect(fixtures.command.mock.calls.map(([action, root]) => [action, root])).toEqual([
    ["inventory", "/class"],
    ["assess-subtitles", "/class"],
    ["import-transcript", "/class"],
  ]);
});

it("keeps the recording panel loading until its project is available", async () => {
  fixtures.command
    .mockReset()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ media: [{ source }] });
  using projects = vi.spyOn(fixtures, "projects").mockReturnValue([]);
  const panel = () => (
    <RecordingPanel
      surface={scientRecordingSurface(project.id, source)}
      threadRef={{ environmentId: project.environmentId, threadId: ThreadId.make("thread") }}
      onRevealComposer={vi.fn()}
      onClose={vi.fn()}
    />
  );
  await using screen = await render(panel());
  await expect.element(screen.getByRole("status")).toHaveTextContent("Loading recording…");
  expect(fixtures.command).not.toHaveBeenCalled();
  projects.mockReturnValue([project]);
  await screen.rerender(panel());
  await expect.element(screen.getByRole("button", { name: "Transcribe…" })).toBeVisible();
  expect(fixtures.command.mock.calls.map(([action, root]) => [action, root])).toEqual([
    ["list", "/class"],
    ["media-list", "/class"],
  ]);
});
