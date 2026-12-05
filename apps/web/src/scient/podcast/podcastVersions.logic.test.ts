import {
  MAX_PODCAST_SCRIPT_CHARACTERS,
  MessageId,
  ProjectSavePodcastInput,
  RunId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { expect, it } from "vitest";
import { makeThreadProjectionFixture, makeStreamingTimelineFixture } from "../../test-fixtures";
import {
  formatPodcastDocument,
  podcastDocumentAudioStem,
  podcastDocumentSources,
  readPodcastDocument,
} from "./podcastDocument";
import {
  defaultEpisode,
  isTargetMinutes,
  livePodcastScript,
  podcastVersions,
  podcastSectionMinutes,
  revisionRequest,
  scriptRequest,
} from "./podcastVersions";

const isSavePodcastInput = Schema.is(ProjectSavePodcastInput);

it("keeps the target and source report when saving a script at the narration limit", () => {
  const script = "a".repeat(MAX_PODCAST_SCRIPT_CHARACTERS);
  const sourceReport = [
    { name: "Sample paper", status: "abstract", sourceId: "sample" },
    {
      name: "methods.pdf",
      path: "methods.pdf",
      status: "ready",
      pdfPages: [{ first: 1, last: 3 }],
    },
    { name: "locked.pdf", path: "locked.pdf", status: "unreadable", reason: "Locked" },
  ] as const;
  const transcript = formatPodcastDocument({
    settings: { ...defaultEpisode, length: "60" },
    sources: ["methods.pdf"],
    library: [{ id: "sample", title: "Sample paper" }],
    sourceReport,
    sourceRoot: "/path/to/worktree",
    focus: "Explain the sample results.",
    script,
  });
  expect(
    isSavePodcastInput({
      cwd: "/test",
      stem: "test",
      audio: Uint8Array.of(1),
      transcript,
    }),
  ).toBe(true);
  const reopened = readPodcastDocument(transcript);
  expect(reopened?.script).toBe(script);
  expect(reopened?.settings.length).toBe("60");
  expect(reopened?.sourceReport).toEqual(sourceReport);
  expect(reopened?.sourceRoot).toBe("/path/to/worktree");
  expect(podcastDocumentSources(reopened!, "Pasted text")).toEqual(sourceReport);
  expect(podcastDocumentAudioStem("Podcasts/Sample episode__12345678.md", reopened!)).toBe(
    "Sample episode__12345678",
  );
});

it("plans a 60-minute target in bounded sections without splitting a short target", () => {
  expect(isTargetMinutes("1")).toBe(true);
  expect(podcastSectionMinutes("1")).toEqual([]);
  expect(isTargetMinutes("60")).toBe(true);
  expect(podcastSectionMinutes("60")).toEqual([15, 15, 15, 15]);
  expect(podcastSectionMinutes("16")).toEqual([8, 8]);
  expect(isTargetMinutes("61")).toBe(false);
});

it("preserves swapped host voices in saved scripts and opens older scripts without the option", () => {
  const document = {
    sources: [],
    library: [],
    focus: "",
    script: "Host 1: Welcome.",
  };
  const settings = { ...defaultEpisode, secondVoice: "am_adam" as const };
  expect(
    readPodcastDocument(formatPodcastDocument({ ...document, settings }))?.settings,
  ).not.toHaveProperty("reverseVoices");
  const swapped = { ...document, settings: { ...settings, reverseVoices: true as const } };
  expect(readPodcastDocument(formatPodcastDocument(swapped))).toEqual(swapped);
});

it.each([
  ["q8, ", "", "en"],
  ["", "", "en"],
  ["", ", he", "he"],
  ["", ", es-ES", "es-ES"],
])(
  "reopens an episode with model prefix %j and language suffix %j as %s",
  (prefix, suffix, language) => {
    const { thread, updatedAt } = makeThreadProjectionFixture();
    const sources = ["papers/Original (draft).pdf", "notes/Methods.docx"];
    const prompts = [scriptRequest, "What is a confidence interval?", revisionRequest];
    const scripts = ["Original narration.", "Unrelated reply.", "Revised narration."];
    const runs = prompts.map((_, index) => ({
      id: RunId.make("run-" + index),
      threadId: thread.id,
      ordinal: index + 1,
      providerInstanceId: thread.providerInstanceId,
      modelSelection: thread.modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("message-" + index),
      rootNodeId: null,
      activeAttemptId: null,
      status: "completed" as const,
      requestedAt: updatedAt,
      startedAt: updatedAt,
      completedAt: updatedAt,
      checkpointId: null,
      contextHandoffId: null,
    }));
    const messages = runs.flatMap((run, index) => {
      const source = index === 0 ? sources[0]! : sources[1]!;
      const prompt = [
        prompts[index],
        "",
        "- " + serializeComposerFileLink(source),
        "",
        index === 2
          ? `Narration settings: ${prefix}am_adam, solo, quick${suffix}\nEpisode version: 2\nEpisode focus: Explain the method.`
          : "",
      ].join("\n");
      const fields = {
        threadId: thread.id,
        runId: run.id,
        nodeId: null,
        createdBy: "user" as const,
        creationSource: "web" as const,
        streaming: false,
        attachments: [],
        createdAt: updatedAt,
        updatedAt,
      };
      return [
        { ...fields, id: run.userMessageId, role: "user" as const, text: prompt },
        {
          ...fields,
          id: MessageId.make("reply-" + index),
          role: "assistant" as const,
          createdBy: "agent" as const,
          creationSource: "provider" as const,
          text: scripts[index]!,
        },
      ];
    });
    expect(defaultEpisode.length).toBe("20");
    const oversized = "a".repeat(MAX_PODCAST_SCRIPT_CHARACTERS + 1);
    const selectedRecord = { id: "record-1", title: "Methods" };
    const savedMessages = messages.map((message, index) =>
      index === 0
        ? {
            ...message,
            text: message.text + "\nLibrary records: " + JSON.stringify([selectedRecord]),
          }
        : index === 1
          ? { ...message, text: oversized }
          : message,
    );
    expect(podcastVersions({ runs, messages: savedMessages }, thread.id)[0]).toMatchObject({
      oversized: true,
      script: oversized,
      library: [selectedRecord],
    });
    const versions = podcastVersions({ runs, messages }, thread.id);
    expect(podcastVersions({ runs, messages }, "mcp:scoped-id")[0]?.stem).toMatch(
      /^podcast-[a-f0-9]{64}$/u,
    );
    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({
      number: 1,
      stem: "podcast-thread-test",
      sources: [sources[0]],
      settings: { length: "20", language: "en" },
      script: scripts[0],
    });
    expect(versions[1]).toMatchObject({
      number: 2,
      stem: "podcast-message-2",
      sources: [sources[1]],
      settings: { length: "quick", voice: "am_adam", language },
      focus: "Explain the method.",
      script: scripts[2],
    });
    expect(podcastVersions({ runs, messages: messages.slice(-2) }, thread.id)).toEqual([
      versions[1],
    ]);
  },
);

it("reads the developing script from chat before its assistant message is saved", () => {
  const draft = "Host 1: Welcome.\nHost 2: The next";
  const { runId, visibleTurnItems } = makeStreamingTimelineFixture(draft);
  const projection = {
    visibleTurnItems,
    messages: [],
    turnItems: visibleTurnItems.map(({ item }) => item),
  };
  expect(livePodcastScript(projection, runId)).toBe(draft);
  const commentary = visibleTurnItems.map((row) =>
    row.item.type === "assistant_message" && row.item.runId === runId
      ? { ...row, item: { ...row.item, phase: "commentary" as const } }
      : row,
  );
  expect(livePodcastScript({ ...projection, visibleTurnItems: commentary }, runId)).toBe("");
});
