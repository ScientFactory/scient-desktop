import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { dictationRequestLanguage, dictationSelection } from "./scientDictationPlatform";

const ENVIRONMENT = EnvironmentId.make("environment-primary");
const CODEX = ProviderInstanceId.make("codex");

describe("dictation engine routes", () => {
  it("sends a cloud engine choice to that engine, whatever ChatGPT sign-in exists", () => {
    expect(
      dictationSelection(
        { kind: "engine", environmentId: ENVIRONMENT, engineId: "deepgram" },
        { chatGptInstanceId: CODEX, chatGptUnavailableMessage: "" },
      ),
    ).toEqual({ kind: "cloud", engineId: "deepgram" });
    expect(
      dictationSelection({ kind: "engine", environmentId: ENVIRONMENT, engineId: "openai" }, null),
    ).toEqual({ kind: "cloud", engineId: "openai" });
  });

  it("sends ChatGPT to the signed-in provider", () => {
    expect(
      dictationSelection(
        { kind: "chatgpt", environmentId: ENVIRONMENT },
        { chatGptInstanceId: CODEX, chatGptUnavailableMessage: "" },
      ),
    ).toEqual({ kind: "chatgpt", instanceId: CODEX });
  });

  it("explains why ChatGPT cannot transcribe without a sign-in", () => {
    expect(() =>
      dictationSelection(
        { kind: "chatgpt", environmentId: ENVIRONMENT },
        { chatGptInstanceId: null, chatGptUnavailableMessage: "Sign in to ChatGPT in Codex." },
      ),
    ).toThrow(
      expect.objectContaining({ code: "unavailable", message: "Sign in to ChatGPT in Codex." }),
    );
    expect(() => dictationSelection({ kind: "chatgpt", environmentId: ENVIRONMENT }, null)).toThrow(
      expect.objectContaining({ code: "unavailable" }),
    );
  });

  it("names a supported language and leaves the rest to automatic detection", () => {
    expect(dictationRequestLanguage("he-IL")).toBe("he");
    expect(dictationRequestLanguage("en_US")).toBe("en");
    expect(dictationRequestLanguage("auto")).toBeUndefined();
  });
});
