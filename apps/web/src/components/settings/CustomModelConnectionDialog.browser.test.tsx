import "../../index.css";

import {
  ProviderDriverKind,
  ProviderInstanceId,
  type CustomModelConnection,
  type CustomModelSaveInput,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render as _fixtureRender, type Screen } from "../../../test/render";

import { CustomModelConnectionDialog } from "./CustomModelConnectionDialog";
import {
  CustomModelRowActions,
  CustomModelTestGuidance,
  type CustomModelTestNotice,
} from "./CustomModelRowActions";
import type { ModelConnectionStatusKind } from "./customModels";
import { getDriverOption } from "./providerDriverMeta";
import { ProviderModelsSection } from "./ProviderModelsSection";

describe("connection management", () => {
  const connection: CustomModelConnection = {
    id: "shared",
    name: "Shared connection",
    protocol: "openai-completions",
    baseUrl: "https://example.test/v1",
    credentialId: "opaque-reference",
    apiKeySuffix: "abcd",
    models: ["one", "two"].map((id) => ({
      id,
      modelId: id,
      name: id,
      contextWindow: 32000,
      maxOutputTokens: 1024,
      images: false,
      reasoning: false,
      instanceIds: [ProviderInstanceId.make("pi")],
    })),
  };

  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.container = document.createElement("div");
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.container.remove();
  }
  async function render(_fixture: _Fixture, fail = false, keyMissing = false) {
    const onSave = vi.fn(async (_input: CustomModelSaveInput) => {
      if (fail) throw new Error("Custom models changed. Reload and try again.");
    });
    const onClose = vi.fn();
    await act(
      async () =>
        await _fixture.root0.rerender(
          <CustomModelConnectionDialog
            connection={connection}
            revision={7}
            onSave={onSave}
            onClose={onClose}
            onDelete={vi.fn()}
            keyMissing={keyMissing}
          />,
        ),
    );
    return { onSave, onClose };
  }
  it("warns that redirects can forward a dedicated Anthropic key", async () => {
    await using _screen = await _fixtureRender(
      <CustomModelConnectionDialog
        connection={{ ...connection, protocol: "anthropic-messages" }}
        revision={7}
        dedicatedKey
        onSave={vi.fn()}
        onClose={vi.fn()}
        onDelete={vi.fn()}
      />,
      { router: false },
    );
    expect(document.body.textContent).toContain(
      "A redirect can send even a dedicated key to another server.",
    );
  });

  async function change(selector: string, value: string) {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  async function submit() {
    await act(async () => {
      document
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  }
  it("renames without replacing the shared key or dropping models", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const callbacks = await render(_fixture);
    await change('input:not([type="password"]):not([type="checkbox"])', "Renamed");
    await submit();
    expect(callbacks.onSave).toHaveBeenCalledExactlyOnceWith({
      revision: 7,
      connection: {
        id: connection.id,
        name: "Renamed",
        protocol: connection.protocol,
        baseUrl: connection.baseUrl,
        models: connection.models,
      },
    });
    expect(callbacks.onClose).toHaveBeenCalledOnce();
  });
  it("sends replacement keys redacted and clears the draft after success", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const callbacks = await render(_fixture);
    await change('input[type="password"]', "synthetic-replacement-key");
    await submit();
    const saved = callbacks.onSave.mock.calls[0]![0];
    expect(Redacted.value(saved.apiKey!)).toBe("synthetic-replacement-key");
    expect(saved.connection.models).toEqual(connection.models);
    expect(document.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("");
  });
  it("removes the key explicitly without also submitting a replacement", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const callbacks = await render(_fixture);
    await change('input[type="password"]', "draft-key");
    await act(() => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await submit();
    const saved = callbacks.onSave.mock.calls[0]![0];
    expect(saved.removeKey).toBe(true);
    expect(saved).not.toHaveProperty("apiKey");
    expect(saved.connection.models).toEqual(connection.models);
  });
  it("keeps stale-revision failures open without claiming success", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const callbacks = await render(_fixture, true);
    await submit();
    expect(callbacks.onSave.mock.calls[0]![0].revision).toBe(7);
    expect(callbacks.onClose).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Reload and try again");
  });
  it("says a saved key is missing and asks for it again instead of showing its last four", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture, false, true);
    expect(document.body.textContent).toContain("Saved key unavailable");
    expect(document.body.textContent).not.toContain("Key ending in");
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      container: undefined! as HTMLDivElement,
      stack,
      cleanup,
      root0: undefined! as Screen,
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
});

describe("custom model row actions", () => {
  async function _cleanupFixture0(_fixture: _Fixture) {
    await _fixture.root0?.unmount();
    _fixture.host?.remove();
    _fixture.root0 = undefined;
    _fixture.host = undefined;
  }

  const pi = { id: ProviderInstanceId.make("pi"), name: "Pi" };
  const droid = { id: ProviderInstanceId.make("droid"), name: "Droid" };

  async function render(
    _fixture: _Fixture,
    props: {
      testAgents?: ReadonlyArray<typeof pi>;
      statuses?: ReadonlyArray<ModelConnectionStatusKind | undefined>;
      notice?: CustomModelTestNotice | null;
    } = {},
  ) {
    const onTest = vi.fn();
    const onCheckAgain = vi.fn();
    _fixture.host = document.createElement("div");
    _fixture.host.className = "flex items-center gap-2";
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
    await _fixture.root0.rerender(
      <CustomModelRowActions
        busy={false}
        testing={false}
        statuses={props.statuses ?? []}
        testAgents={props.testAgents ?? [pi, droid]}
        notice={props.notice ?? null}
        onCheckAgain={onCheckAgain}
        onTest={onTest}
      />,
    );
    return { onTest, onCheckAgain };
  }

  it("opens the agent menu for a model attached to several agents and tests through the choice", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { onTest } = await render(_fixture);
    await userEvent.click(page.getByRole("button", { name: "Test" }));
    await expect.element(page.getByRole("menuitem", { name: "Pi" })).toBeVisible();
    await expect.element(page.getByText("API charges may apply.")).toBeVisible();
    await userEvent.click(page.getByRole("menuitem", { name: "Droid" }));
    expect(onTest).toHaveBeenCalledExactlyOnceWith(droid.id);
  });

  it("says how to make the model testable when no enabled agent can run a Test", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    _fixture.host = document.createElement("div");
    document.body.append(_fixture.host);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
    await _fixture.root0.rerender(<CustomModelTestGuidance testAgents={[]} agents={[pi, droid]} />);
    await expect
      .element(
        page.getByText(
          "To test this model, select an enabled agent under Use with (Edit): Pi or Droid.",
        ),
      )
      .toBeVisible();
    await _fixture.root0.rerender(
      <CustomModelTestGuidance testAgents={[droid]} agents={[pi, droid]} />,
    );
    await expect.poll(() => _fixture.host?.textContent).toBe("");
  });

  it("keeps the agent choice after a failed Test", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { onTest } = await render(_fixture, {
      notice: { text: "Pi: No response within 45 s.", error: true, agent: pi.id },
    });
    // The failure stays visible and can be retried through the same agent...
    await userEvent.click(page.getByRole("button", { name: /Test failed/ }));
    expect(onTest).toHaveBeenLastCalledWith(pi.id);
    // ...and the other agent can still be chosen.
    await userEvent.click(page.getByRole("button", { name: "Test", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Droid" }));
    expect(onTest).toHaveBeenLastCalledWith(droid.id);
  });

  it("retries a failed Test of a single-agent model through that agent", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { onTest } = await render(_fixture, {
      testAgents: [droid],
      notice: { text: "Droid: 401 Incorrect API key provided", error: true, agent: droid.id },
    });
    await userEvent.click(page.getByRole("button", { name: /Test failed/ }));
    expect(onTest).toHaveBeenCalledExactlyOnceWith(droid.id);
    expect(document.querySelectorAll("button")).toHaveLength(1);
  });

  it("tests through the only agent directly", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { onTest } = await render(_fixture, { testAgents: [droid] });
    await userEvent.click(page.getByRole("button", { name: "Test" }));
    expect(onTest).toHaveBeenCalledExactlyOnceWith(droid.id);
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      host: undefined! as HTMLDivElement | undefined,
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
});

describe("provider-native model catalogs", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.container = document.createElement("div");
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.container.remove();
    vi.unstubAllGlobals();
  }
  async function render(_fixture: _Fixture, driver: string, unavailableReason?: string) {
    const kind = ProviderDriverKind.make(driver);
    const onChange = vi.fn(async () => true);
    const onFavoriteModelsChange = vi.fn();
    const onToggleFavorite = vi.fn();
    await act(
      async () =>
        await _fixture.root0.rerender(
          <ProviderModelsSection
            instanceId={ProviderInstanceId.make(driver)}
            driverKind={kind}
            canManageCustomModels
            supportsCustomModels={getDriverOption(kind)?.supportsCustomModels !== false}
            models={[
              {
                slug: "local/model",
                name: "Local model",
                isCustom: false,
                capabilities: null,
                ...(unavailableReason ? { unavailableReason } : {}),
              },
            ]}
            customModels={[]}
            hiddenModels={[]}
            favoriteModels={[]}
            modelOrder={[]}
            onChange={onChange}
            onFavoriteModelsChange={onFavoriteModelsChange}
            onToggleFavorite={onToggleFavorite}
            onHiddenModelsChange={vi.fn()}
            onModelOrderChange={vi.fn()}
          />,
        ),
    );
    return { onChange, onFavoriteModelsChange, onToggleFavorite };
  }
  // pi and antigravity share the supportsCustomModels: false branch.
  it("keeps pi catalog curation without offering invented models", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const callbacks = await render(_fixture, "pi");
    expect(_fixture.container.textContent).toContain("Local model");
    expect(_fixture.container.textContent).not.toContain("Add custom model");
    const favorite = _fixture.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add Local model to favorites"]',
    );
    expect(favorite).not.toBeNull();
    await act(() => favorite!.click());
    expect(callbacks.onToggleFavorite).toHaveBeenCalledWith("local/model");
    expect(callbacks.onFavoriteModelsChange).not.toHaveBeenCalled();
    expect(callbacks.onChange).not.toHaveBeenCalled();
  });
  // regression: 8b55e253a2 fix(models): exclude known unavailable models from selection
  it("keeps an unavailable model and its explanation on the provider page with picker visibility off", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await render(_fixture, "omp", "Account access required.");
    expect(_fixture.container.textContent).toContain("Local model");
    expect(_fixture.container.textContent).toContain("Unavailable: Account access required.");
    const toggle = _fixture.container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Show Local model in the model picker"]',
    );
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    expect(toggle?.hasAttribute("data-disabled")).toBe(true);
  });
  it("preserves custom-model entry for providers that support it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const callbacks = await render(_fixture, "opencode");
    const add = [..._fixture.container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.includes("Add custom model"),
    );
    expect(add).toBeDefined();
    await act(() => add!.click());
    const input = _fixture.container.querySelector<HTMLInputElement>('input[id$="-custom-model"]')!;
    expect(input).not.toBeNull();
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "custom/model",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(() =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    );
    expect(callbacks.onChange).toHaveBeenCalledWith([
      { slug: "custom/model", name: "custom/model", capabilities: null },
    ]);
    expect(_fixture.container.querySelector('input[id$="-custom-model"]')).toBeNull();
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      container: undefined! as HTMLDivElement,
      stack,
      cleanup,
      root0: undefined! as Screen,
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
});
