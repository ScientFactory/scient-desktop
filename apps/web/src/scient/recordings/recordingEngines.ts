import type { RecordingEngineSelection } from "@t3tools/contracts/settings";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT } from "gt-react";

export type EngineOption = { key: string; label: string; selection: RecordingEngineSelection };
export type EngineGroup = { key: string; label: string; options: readonly EngineOption[] };

export const engineKey = (selection: RecordingEngineSelection) =>
  selection.kind === "local"
    ? `local:${selection.modelId}`
    : selection.kind === "cloud"
      ? `cloud:${selection.engineId}`
      : `chatgpt:${selection.instanceId}${selection.model ? `:${selection.model}` : ""}`;

/**
 * Recording engines grouped by account, then model: each ChatGPT sign-in with Transcribe and the
 * models that name speakers, the models on this computer, then each cloud account.
 */
export function useRecordingEngineGroups(input: {
  chatgpt: readonly ServerProvider[];
  local: readonly { id: string; name: string }[];
  cloud: readonly { id: string; model: string; account: string }[];
}): EngineGroup[] {
  const gt = useGT();
  const groups: EngineGroup[] = input.chatgpt.map((provider) => {
    const transcribe: RecordingEngineSelection = {
      kind: "chatgpt",
      instanceId: provider.instanceId,
    };
    return {
      key: `chatgpt:${provider.instanceId}`,
      label:
        input.chatgpt.length === 1
          ? gt`ChatGPT`
          : gt`ChatGPT · ${{ connection: provider.displayName ?? provider.instanceId }}`,
      options: [
        { key: engineKey(transcribe), label: gt`Transcribe`, selection: transcribe },
        ...provider.models
          .filter((model) => model.supportsAudioInput)
          .map((model) => {
            const selection: RecordingEngineSelection = {
              kind: "chatgpt",
              instanceId: provider.instanceId,
              model: model.slug,
            };
            return { key: engineKey(selection), label: model.name, selection };
          }),
      ],
    };
  });
  if (input.local.length)
    groups.push({
      key: "local",
      label: gt`This computer`,
      options: input.local.map((model) => {
        const selection: RecordingEngineSelection = { kind: "local", modelId: model.id };
        return { key: engineKey(selection), label: model.name, selection };
      }),
    });
  const accounts = new Map<string, EngineOption[]>();
  for (const engine of input.cloud) {
    const selection: RecordingEngineSelection = { kind: "cloud", engineId: engine.id };
    accounts.set(engine.account, [
      ...(accounts.get(engine.account) ?? []),
      { key: engineKey(selection), label: engine.model, selection },
    ]);
  }
  for (const [account, options] of accounts)
    groups.push({ key: `cloud:${account}`, label: account, options });
  return groups;
}

/** The ChatGPT sign-ins that can transcribe: Codex connections signed in to ChatGPT. */
export const transcribingChatGpt = (signedIn: readonly ServerProvider[]) =>
  signedIn.filter((provider) => provider.driver === "codex");
