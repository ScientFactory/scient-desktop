import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  environmentId: "local",
  providers: [] as ServerProvider[],
  setEnabled: vi.fn(),
  refreshProviders: vi.fn(),
  toast: vi.fn(),
  document: {
    instructions: "# External instructions",
    unavailableReason: undefined as string | undefined,
  },
}));

vi.mock("@effect/atom-react", async (actual) => ({
  ...(await actual<typeof import("@effect/atom-react")>()),
  useAtomValue: () => state.providers,
}));
vi.mock("../../state/server", () => ({
  primaryServerProvidersAtom: null,
  serverEnvironment: { refreshProviders: "refresh-providers" },
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => state.environmentId,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === "refresh-providers" ? state.refreshProviders : state.setEnabled,
}));
vi.mock("./scientSkillsState", () => ({
  setProviderSkillEnabled: null,
  providerSkillDocument: (input: unknown) => input,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: state.document, error: null }),
}));
vi.mock("../extensions/ExtensionContentDialog", () => ({
  ExtensionContentDialog: ({
    children,
    footer,
  }: {
    children: React.ReactNode;
    footer: React.ReactNode;
  }) => (
    <div role="dialog">
      {children}
      {footer}
    </div>
  ),
}));
vi.mock("../../components/ChatMarkdown", () => ({
  default: ({ text }: { text: string }) => <div>{text}</div>,
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: state.toast } }));
vi.mock("@tanstack/react-router", async (_actualRouter) => ({
  ...(await _actualRouter<typeof import("@tanstack/react-router")>()),
  Link: "a",
}));
vi.mock("../../components/chat/ProviderInstanceIcon", () => ({
  ProviderInstanceIcon: () => null,
}));
vi.mock("../../components/chat/providerIconUtils", () => ({
  AVAILABLE_PROVIDER_OPTIONS: [{ value: "codex", label: "Codex" }],
}));
vi.mock("../../components/settings/settingsLayout", () => ({
  SettingsPageContainer: "main",
  SettingsSection: "section",
  SettingsRow: ({
    title,
    description,
    status,
    control,
    onClick,
  }: {
    title: React.ReactNode;
    description?: React.ReactNode;
    status: string;
    control?: React.ReactNode;
    onClick?: React.MouseEventHandler<HTMLDivElement>;
  }) => (
    <div
      onClick={onClick}
      data-title={
        typeof title === "string"
          ? title
          : (title as React.ReactElement<{ children: string }>).props.children
      }
      data-status={status}
    >
      {title}
      <p data-description="">{description}</p>
      {control}
    </div>
  ),
}));
vi.mock("../../components/settings/SettingsSourceStrip", () => ({
  SettingsSourceGroup: "div",
  SettingsSourcePanel: "div",
  SettingsSourceStrip: "div",
  SettingsSourceStripItem: ({ label, onToggle }: { label: string; onToggle: () => void }) => (
    <button onClick={onToggle}>{label}</button>
  ),
}));
vi.mock("../../components/ui/switch", () => ({
  Switch: ({
    checked,
    disabled,
    motion,
    onCheckedChange,
    ...props
  }: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    disabled?: boolean;
    motion?: "default" | "none";
    className?: string;
  }) => (
    <button
      {...props}
      data-switch=""
      data-checked={checked}
      data-motion={motion}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onCheckedChange(!checked);
      }}
    />
  ),
}));

import { AgentSkills } from "./AgentSkills";

const instanceId = ProviderInstanceId.make("codex-personal");

function provider(firstEnabled = true): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-21T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [
      {
        name: "first",
        path: "/skills/first/SKILL.md",
        scope: "user",
        enabled: firstEnabled,
        canSetEnabled: true,
      },
      {
        name: "second",
        path: "/skills/second/SKILL.md",
        scope: "user",
        enabled: true,
        canSetEnabled: true,
      },
    ],
  };
}

function deferredResult() {
  let resolve!: (value: { _tag: "Success" | "Failure" }) => void;
  const promise = new Promise<{ _tag: "Success" | "Failure" }>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const switches = (_fixture: _Fixture) => [
  ..._fixture.container.querySelectorAll<HTMLButtonElement>("[data-switch]"),
];

describe("AgentSkills activation", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    state.environmentId = "local";
    state.providers = [provider()];
    state.setEnabled.mockReset();
    state.refreshProviders.mockReset().mockResolvedValue({
      _tag: "Success",
      value: { providers: [provider()] },
    });
    state.toast.mockReset();
    await act(async () => {
      _fixture.container = document.createElement("div");
      document.body.append(_fixture.container);
      _fixture.root0 = _fixture.stack.use(
        await _fixtureRender(null, { container: _fixture.container, router: false }),
      );
      await _fixture.root0.rerender(
        <AgentSkills
          environmentId={state.environmentId as EnvironmentId}
          providers={state.providers}
        />,
      );
    });
    await act(() => {
      _fixture.container.querySelector("button")?.click();
    });
  }

  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    _fixture.container.remove();
    vi.unstubAllGlobals();
  }

  it("applies only the last choice after an earlier write and ignores intermediate snapshots", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const first = deferredResult();
    const last = deferredResult();
    state.setEnabled.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);

    await act(() => switches(_fixture)[0]?.click());
    await act(() => switches(_fixture)[0]?.click());
    expect(switches(_fixture)[0]!.dataset.checked === "true").toBe(true);
    expect(state.setEnabled).toHaveBeenCalledTimes(1);

    await act(async () => {
      state.providers = [provider(true)];
      await _fixture.root0.rerender(
        <AgentSkills
          environmentId={state.environmentId as EnvironmentId}
          providers={state.providers}
        />,
      );
    });
    expect([
      ..._fixture.container.querySelectorAll('[data-status="Personal · Updating"]'),
    ]).toHaveLength(1);

    await act(async () => first.resolve({ _tag: "Success" }));
    expect(state.setEnabled).toHaveBeenCalledTimes(2);
    expect(state.setEnabled.mock.calls[1]?.[0].input.enabled).toBe(true);
    expect([
      ..._fixture.container.querySelectorAll('[data-status="Personal · Updating"]'),
    ]).toHaveLength(1);

    await act(async () => last.resolve({ _tag: "Success" }));
    expect(state.setEnabled).toHaveBeenCalledTimes(2);
    expect(switches(_fixture)[0]!.dataset.checked === "true").toBe(true);
    expect([
      ..._fixture.container.querySelectorAll('[data-status="Personal · Updating"]'),
    ]).toHaveLength(0);
  });

  it("refreshes and reports a failed write instead of replaying queued clicks", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const failure = deferredResult();
    state.setEnabled.mockReturnValueOnce(failure.promise);
    state.refreshProviders.mockResolvedValueOnce({
      _tag: "Success",
      value: { providers: [provider(false)] },
    });

    await act(() => switches(_fixture)[0]?.click());
    await act(() => switches(_fixture)[0]?.click());
    await act(async () => failure.resolve({ _tag: "Failure" }));

    expect(state.setEnabled).toHaveBeenCalledTimes(1);
    expect(state.refreshProviders).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("local"),
      input: { instanceId },
    });
    expect(switches(_fixture)[0]!.dataset.checked === "true").toBe(false);
    expect(state.toast).toHaveBeenCalledOnce();
  });

  it("reverts a failed write and releases a successful one to the provider snapshot", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const failure = deferredResult();
    state.setEnabled.mockReturnValueOnce(failure.promise);
    await act(() => {
      switches(_fixture)[0]?.click();
    });
    expect(switches(_fixture)[0]!.dataset.checked === "true").toBe(false);
    await act(async () => {
      failure.resolve({ _tag: "Failure" });
    });
    expect(switches(_fixture)[0]!.dataset.checked === "true").toBe(true);
    expect(switches(_fixture)[0]?.getAttribute("disabled")).toBeNull();

    const success = deferredResult();
    state.setEnabled.mockReturnValueOnce(success.promise);
    await act(() => {
      switches(_fixture)[0]?.click();
    });
    await act(async () => {
      success.resolve({ _tag: "Success" });
    });
    expect(switches(_fixture)[0]!.dataset.checked === "true").toBe(false);
    expect([
      ..._fixture.container.querySelectorAll('[data-status="Personal · Updating"]'),
    ]).toHaveLength(0);
    expect([
      ..._fixture.container.querySelectorAll('[data-status="Personal · Deactivated"]'),
    ]).toHaveLength(1);

    await act(async () => {
      state.providers = [provider(false)];
      await _fixture.root0.rerender(
        <AgentSkills
          environmentId={state.environmentId as EnvironmentId}
          providers={state.providers}
        />,
      );
    });
    expect(switches(_fixture)[0]!.dataset.checked === "true").toBe(false);
    await act(async () => {
      state.providers = [provider(true)];
      await _fixture.root0.rerender(
        <AgentSkills
          environmentId={state.environmentId as EnvironmentId}
          providers={state.providers}
        />,
      );
    });
    expect(switches(_fixture)[0]!.dataset.checked === "true").toBe(true);
  });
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
