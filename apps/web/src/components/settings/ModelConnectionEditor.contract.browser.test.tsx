import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { type ReactNode } from "react";

import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type CustomModelConnection,
  type CustomModelSaveInput,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { ModelConnectionEditor } from "./ModelConnectionEditor";

async function _setupFixture0(_fixture: _Fixture) {
  await undefined;
}

async function mount(_fixture: _Fixture, node: ReactNode) {
  if (!_fixture.root0) {
    _fixture.host = document.createElement("div");
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
  }
  await act(async () => await _fixture.root0!.rerender(node));
  return _fixture.host;
}
async function _cleanupFixture1(_fixture: _Fixture) {
  if (_fixture.root0) await act(async () => await _fixture.root0!.unmount());
  _fixture.host?.remove();
  _fixture.root0 = undefined;
  vi.unstubAllGlobals();
}

const pi = ProviderInstanceId.make("pi");
const droid = ProviderInstanceId.make("droid");
const connection: CustomModelConnection = {
  id: "shared",
  name: "Shared endpoint",
  baseUrl: "https://example.test/v1",
  protocol: "openai-completions",
  credentialId: "opaque-key-ref",
  models: [
    {
      id: "one",
      modelId: "one",
      name: "One",
      contextWindow: 32000,
      maxOutputTokens: 1024,
      reasoning: false,
      reasoningMetadata: {
        status: "known",
        source: "provider",
        checkedAt: "2026-09-06T00:00:00Z",
        stale: false,
        supported: true,
        levels: ["low", "medium", "high"],
        defaultLevel: "medium",
      },
      images: false,
      instanceIds: [pi],
    },
  ],
};
async function editor(
  _fixture: _Fixture,
  options: {
    connection?: CustomModelConnection;
    connections?: CustomModelConnection[];
    edit?: boolean;
    agents?: ReadonlyArray<{ id: ProviderInstanceId; name: string; driver?: ProviderDriverKind }>;
    defaultInstanceIds?: ReadonlyArray<ProviderInstanceId>;
  } = {},
) {
  const onSave = vi.fn(async (_input: CustomModelSaveInput) => {});
  const onClose = vi.fn();
  await mount(
    _fixture,
    <ModelConnectionEditor
      settings={{ revision: 7, connections: options.connections ?? [connection] }}
      target={{
        ...(options.connection ? { connection: options.connection } : {}),
        ...(options.edit ? { model: (options.connection ?? connection).models[0]! } : {}),
      }}
      agents={options.agents ?? [{ id: pi, name: "Pi" }]}
      defaultInstanceIds={options.defaultInstanceIds ?? [pi]}
      onSave={onSave}
      onClose={onClose}
    />,
  );
  const field = (label: string) => {
    const wrapper = [...document.querySelectorAll("label, div")]
      .reverse()
      .find(
        (element) =>
          [...element.children].some(
            (child) => child.tagName === "SPAN" && child.firstChild?.textContent === label,
          ) && element.querySelector("input,select"),
      );
    const input = wrapper?.querySelector<HTMLInputElement | HTMLSelectElement>("input,select");
    if (!input) throw new Error("Missing field " + label);
    return input;
  };
  const change = async (label: string, value: string) => {
    const target =
      label === "API key"
        ? document.querySelector<HTMLInputElement>('input[aria-label="API key"]')!
        : field(label);
    await userEvent.fill(target, value);
  };
  const choose = async (label: string, value: string) =>
    await userEvent.selectOptions(field(label) as HTMLSelectElement, value);
  const useExisting = async () =>
    await page.getByRole("button", { name: /Use existing (key|connection)/ }).click();
  const submit = async () => {
    await act(async () => {
      document
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  };
  const advanced = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Advanced",
  );
  if (advanced?.getAttribute("aria-expanded") !== "true") await act(() => advanced?.click());
  return {
    field,
    change,
    choose,
    useExisting,
    submit,
    onSave,
    onClose,
  };
}

describe("custom model editor", () => {
  it("creates a redacted API-key submission attached to the default agents", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The panel passes the enabled agents (or the agent that opened the editor).
    const f = await editor(_fixture, {
      agents: [
        { id: droid, name: "Droid" },
        { id: pi, name: "Pi" },
      ],
      defaultInstanceIds: [droid],
    });
    await f.change("Model ID", "model-id");
    await f.change("API key", "synthetic-key");
    await f.submit();
    const saved = f.onSave.mock.calls[0]![0];
    expect(saved.revision).toBe(7);
    expect(Redacted.value(saved.apiKey!)).toBe("synthetic-key");
    expect(saved.connection.models[0]).toMatchObject({
      modelId: "model-id",
      name: "model-id",
      instanceIds: [droid],
    });
    expect(f.onClose).toHaveBeenCalledOnce();
  });
  // regression: 9c85e2c8be fix(custom-models): keep provider test failures local
  it("preserves an existing model's explicit agent attachments", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const f = await editor(_fixture, {
      connection,
      edit: true,
      agents: [
        { id: droid, name: "Droid" },
        { id: pi, name: "Pi" },
      ],
    });
    await f.submit();
    expect(f.onSave.mock.calls[0]![0].connection.models[0]!.instanceIds).toEqual([pi]);
  });
  it("adds a model to a saved connection without rewriting its key or other models", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const f = await editor(_fixture, { connection });
    await f.change("Model ID", "two");
    await f.change("Context window", "65536");
    await f.change("Max output tokens", "8192");
    await f.submit();
    const saved = f.onSave.mock.calls[0]![0];
    expect(saved).not.toHaveProperty("apiKey");
    expect(saved.connection.id).toBe("shared");
    expect(saved.connection.models).toHaveLength(2);
    expect(saved.connection.models[0]).toEqual(connection.models[0]);
  });
  it("offers only connections for the selected service and reuses their exact endpoint and key reference", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const openai = {
      ...connection,
      id: "openai-work",
      name: "Work",
      apiKeySuffix: "a7X9",
      baseUrl: "https://api.openai.com/v1",
    };
    const router = { ...connection, id: "router", baseUrl: "https://openrouter.ai/api/v1" };
    const f = await editor(_fixture, { connections: [openai, router, connection] });
    await f.choose("Model provider", "openai");
    expect(f.field("API key").querySelector('option[value="openai-work"]')).not.toBeNull();
    expect(f.field("API key").querySelector('option[value="router"]')).toBeNull();
    await f.choose("API key", "");
    await f.change("API key", "draft-must-not-be-sent");
    await f.useExisting();
    expect(f.field("API key").value).toBe("openai-work");
    expect(
      [...document.querySelectorAll("label")].some(
        (element) => element.querySelector("span")?.textContent === "Base URL",
      ),
    ).toBe(false);
    expect(document.querySelector('input[type="password"]')).toBeNull();
    await f.change("Model ID", "new-model");
    await f.submit();
    const saved = f.onSave.mock.calls[0]![0];
    expect(saved).not.toHaveProperty("apiKey");
    expect(saved).not.toHaveProperty("removeKey");
    expect(saved.connection).toMatchObject({
      id: openai.id,
      baseUrl: openai.baseUrl,
      protocol: openai.protocol,
    });
    expect(saved.connection.models).toHaveLength(2);
    expect(saved.connection.models[0]).toEqual(openai.models[0]);
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    host: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root0: undefined! as Screen | undefined,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
