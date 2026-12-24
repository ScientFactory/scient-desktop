// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import { describe, expect, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as Schema from "effect/Schema";

import {
  OmpAgentEndEvent,
  OmpMessageEndEvent,
  OmpMessageStartEvent,
  OmpMessageUpdateEvent,
  OmpRpcAvailableModels,
  OmpRpcState,
} from "./schema.ts";

const decodeState = Schema.decodeUnknownSync(OmpRpcState);
const decodeModels = Schema.decodeUnknownSync(OmpRpcAvailableModels);
const decodeMessageStart = Schema.decodeUnknownSync(OmpMessageStartEvent);
const decodeMessageUpdate = Schema.decodeUnknownSync(OmpMessageUpdateEvent);
const decodeMessageEnd = Schema.decodeUnknownSync(OmpMessageEndEvent);
const decodeAgentEnd = Schema.decodeUnknownSync(OmpAgentEndEvent);

const fixtureDirectory = NodePath.resolve(
  NodeURL.fileURLToPath(new URL("../test/fixtures/v18.2.8", import.meta.url)),
);

const frames = (name: string): ReadonlyArray<unknown> =>
  NodeFS.readFileSync(NodePath.join(fixtureDirectory, name), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

describe("OMP v18.2.8 recorded fixtures", () => {
  it("decodes real state and model capabilities", () => {
    const values = frames("state-and-models.jsonl");
    const state = decodeState((values[0] as { data: unknown }).data);
    expect(state.model).toMatchObject({ provider: "ollama", id: "qwen3.6:35b-a3b" });
    const models = decodeModels((values[1] as { data: unknown }).data);
    expect(models.models[0]?.input).toEqual(["text", "image"]);
  });

  it("keeps models with unknown native context capacity without losing image metadata", () => {
    const { models } = decodeModels({
      models: [
        {
          provider: "native",
          id: "unknown-capacity",
          contextWindow: null,
          input: ["text", "image"],
        },
        { provider: "native", id: "known-capacity", contextWindow: 128000, input: ["text"] },
      ],
    });
    expect(models).toHaveLength(2);
    expect(models[0]?.contextWindow).toBeNull();
    expect(models[0]?.input).toEqual(["text", "image"]);
    expect(models[1]?.contextWindow).toBe(128000);
    expect(() =>
      decodeModels({ models: [{ provider: "native", id: "bad", contextWindow: "unknown" }] }),
    ).toThrow();
    expect(() => decodeModels({ models: [{ provider: "native", contextWindow: null }] })).toThrow();
  });

  it("preserves session settlement separately from foreground idleness", () => {
    expect(
      decodeState({ isStreaming: false, isSettled: false, hasPendingAsyncWork: true }),
    ).toEqual({
      isStreaming: false,
      isSettled: false,
      hasPendingAsyncWork: true,
    });
  });

  it("decodes a complete real assistant turn", () => {
    const values = frames("live-turn.jsonl");
    expect(decodeMessageStart(values[3]).message.role).toBe("user");
    expect(decodeMessageStart(values[5]).message.role).toBe("assistant");
    expect(decodeMessageUpdate(values[6])).toMatchObject({
      type: "message_update",
    });
    expect(decodeMessageEnd(values[8]).message.role).toBe("assistant");
    expect(decodeAgentEnd(values[10])).toMatchObject({
      type: "agent_end",
      isTerminal: true,
    });
  });
});
