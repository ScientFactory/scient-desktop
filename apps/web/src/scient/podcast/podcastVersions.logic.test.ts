import { MessageId, RunId } from "@t3tools/contracts";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { expect, it } from "vitest";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { defaultEpisode, podcastVersions, revisionRequest, scriptRequest } from "./podcastVersions";

it.each(["q8, ", ""])(
  "reopens an episode and revision with narration model prefix %j",
  (prefix) => {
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
          ? `Narration settings: ${prefix}am_adam, solo, quick\nEpisode version: 2\nEpisode focus: Explain the method.`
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
    const oversized = "a".repeat(64001);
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
      settings: { length: "20" },
      script: scripts[0],
    });
    expect(versions[1]).toMatchObject({
      number: 2,
      stem: "podcast-message-2",
      sources: [sources[1]],
      settings: { length: "quick", voice: "am_adam" },
      focus: "Explain the method.",
      script: scripts[2],
    });
    expect(podcastVersions({ runs, messages: messages.slice(-2) }, thread.id)).toEqual([
      versions[1],
    ]);
  },
);
