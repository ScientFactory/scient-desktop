import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { RegistryContext } from "@effect/atom-react";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { AssetAccessError, type AssetCreateUrlResult } from "@t3tools/contracts/assets";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  EnvironmentFilePath,
  type EnvironmentFileLinkResolution,
} from "@t3tools/contracts/fileOpening";
import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const mint = vi.hoisted(() => vi.fn<() => Promise<AssetCreateUrlResult>>());
const fileResolution = vi.hoisted(() =>
  vi.fn<
    (target: {
      environmentId: EnvironmentId;
      input: { path: EnvironmentFilePath };
    }) => EnvironmentFileLinkResolution
  >(),
);
const fileResolutionRequest = vi.hoisted(() => vi.fn());
const access = vi.hoisted(() => ({ ready: true }));
const remoteOpen = vi.hoisted(() => ({
  state: { mode: "local-exec" as "local-exec" | "remote-unavailable" },
  isResolved: true,
  label: "media-host",
  httpBaseUrl: "https://host.test",
}));
// Atoms derived from the server config run in the real registry over a missing config.
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => noConfig) as never },
  };
});
// Keep the real query runner and registry: refreshes during waiting requests are skipped.
vi.mock(import("../state/assets"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const isAssetError = Schema.is(AssetAccessError);
  const family = Atom.family((_key: string) =>
    Atom.make(
      Effect.tryPromise({
        try: () => mint(),
        catch: (error) => (isAssetError(error) ? error : new Cause.UnknownError(error)),
      }),
    ).pipe(Atom.keepAlive),
  );
  return {
    ...actual,
    assetEnvironment: {
      ...actual.assetEnvironment,
      createUrl: (target) => family(JSON.stringify(target)),
    },
  };
});
vi.mock(import("../scient/fileOpening/environmentFileState"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const family = Atom.family((target: Parameters<typeof actual.environmentFileLinkResolution>[0]) =>
    Atom.make(Effect.sync(() => fileResolution(target))),
  );
  return {
    ...actual,
    environmentFileLinkResolution: (
      target: Parameters<typeof actual.environmentFileLinkResolution>[0],
    ) => {
      fileResolutionRequest(target);
      return family(target);
    },
  };
});
vi.mock(import("../state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({
    canReadFiles: access.ready,
    isPending: !access.ready,
    error: null,
  }),
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (_id, scope) => access.ready && scope === AuthFilesystemReadScope,
  useEnvironmentScope: (_id, scope) => access.ready && scope === AuthFilesystemReadScope,
  readPreparedConnection: (() => ({
    httpBaseUrl: "https://host.test",
    target: remoteOpen.isResolved
      ? new PrimaryConnectionTarget({
          environmentId: EnvironmentId.make("media-environment"),
          label: remoteOpen.label,
          httpBaseUrl: remoteOpen.httpBaseUrl,
          wsBaseUrl: "wss://host.test",
        })
      : undefined,
  })) as never,
  usePreparedConnection: (() => ({
    _tag: "Some",
    value: { httpBaseUrl: "https://host.test" },
  })) as never,
}));

vi.mock(import("../remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenResolution: () => remoteOpen,
}));

import ChatMarkdown from "./ChatMarkdown";
import { assetEnvironment } from "../state/assets";
import { useRightPanelStore } from "../rightPanelStore";

const imageUrl = (version: string) =>
  `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>#${version}`;
const assetResult = (version: string): AssetCreateUrlResult => ({
  relativeUrl: imageUrl(version),
  expiresAt: 1,
});

function setup() {
  access.ready = true;
  fileResolutionRequest.mockReset();
  fileResolution.mockReset().mockImplementation((target) => ({
    _tag: "literal",
    path: target.input.path,
  }));
  mint.mockReset().mockResolvedValue(assetResult("updated"));
  remoteOpen.isResolved = true;
  remoteOpen.state.mode = "local-exec";
  remoteOpen.label = "media-host";
  remoteOpen.httpBaseUrl = "https://host.test";
  const registry = AtomRegistry.make();
  return { registry, [Symbol.dispose]: () => registry.dispose() };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function renderInRegistry(registry: AtomRegistry.AtomRegistry, ui: ReactNode) {
  const wrap = (node: ReactNode) => (
    <RegistryContext.Provider value={registry}>{node}</RegistryContext.Provider>
  );
  const screen = await render(wrap(ui));
  return Object.assign(screen, { update: (node: ReactNode) => screen.rerender(wrap(node)) });
}

// regression: da7c4f234d test(web): chat markdown and timeline tests run in a real browser (#20905)
it("opens host media through server authorization before the client grant loads", async () => {
  using env = setup();
  access.ready = false;
  mint.mockResolvedValue({ relativeUrl: "/api/assets/image.png", expiresAt: 1 });
  const expanded = deferred<unknown>();
  const onImageExpand = vi.fn(expanded.resolve);
  await using screen = await renderInRegistry(
    env.registry,
    <ChatMarkdown
      cwd="/repo"
      threadRef={{
        environmentId: EnvironmentId.make("media-environment"),
        threadId: ThreadId.make("media-thread"),
      }}
      text="[Open image](/tmp/image.png)"
      onImageExpand={onImageExpand}
    />,
  );
  const link = screen.container.querySelector<HTMLAnchorElement>('a[href="/tmp/image.png"]');
  expect(link).not.toBeNull();
  await act(async () => link!.click());
  expect(await expanded.promise).toMatchObject({
    images: [expect.objectContaining({ src: "https://host.test/api/assets/image.png" })],
  });
});

const threadRef = {
  environmentId: EnvironmentId.make("media-environment"),
  threadId: ThreadId.make("media-thread"),
};

function markdown(workspaceMutationId?: string | null) {
  return (
    <ChatMarkdown
      cwd="/repo"
      imageBaseDir="/repo"
      threadRef={threadRef}
      text="![Diagram](diagram.svg)"
      imageCaptions={false}
      workspaceMutationId={workspaceMutationId}
    />
  );
}

function renderedImage(container: HTMLElement) {
  return container.querySelector<HTMLImageElement>('img[alt="Diagram"]')?.getAttribute("src");
}

// regression: 479dfd46d1 fix(upstream): compose workspace image refresh with Scient cards
it("unversioned images keep their cached URL across reopening", async () => {
  using env = setup();
  await using screen = await renderInRegistry(env.registry, markdown(undefined));
  expect(renderedImage(screen.container)).toBe(imageUrl("updated"));
  mint.mockResolvedValue(assetResult("changed"));

  await screen.update(markdown(undefined));
  await screen.update(null);
  await screen.update(markdown(undefined));

  expect(renderedImage(screen.container)).toBe(imageUrl("updated"));
  expect(mint).toHaveBeenCalledTimes(1);
});

// As markup in the page, an SVG file could run its scripts.
it("draws an SVG file only as an image, also when it is expanded", async () => {
  using env = setup();
  const url = imageUrl("drawn").replace("<svg ", '<svg data-file-svg="" ');
  mint.mockResolvedValue({ relativeUrl: url, expiresAt: 1 });
  await using screen = await renderInRegistry(env.registry, markdown(undefined));
  await screen.getByRole("button", { name: "Expand Diagram" }).click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(url),
  );
  expect(renderedImage(screen.container)).toBe(url);
  expect(document.querySelector("[data-file-svg], iframe, object, embed")).toBeNull();
});

// regression: 479dfd46d1 fix(upstream): compose workspace image refresh with Scient cards
it("reopening an image with no workspace mutation replaces its cached URL", async () => {
  using env = setup();
  mint.mockResolvedValueOnce(assetResult("stale"));
  await using screen = await renderInRegistry(env.registry, markdown(null));
  expect(renderedImage(screen.container)).toBe(imageUrl("stale"));
  await screen.update(null);

  mint.mockResolvedValue(assetResult("updated"));
  await screen.update(markdown(null));

  expect(renderedImage(screen.container)).toBe(imageUrl("updated"));
  expect(mint).toHaveBeenCalledTimes(2);
});

// A signed URL names one file; once it is gone, a new URL names the copy the chat kept.
it("asks once for a new URL when an outside image's signed URL stops loading", async () => {
  using env = setup();
  const broken = { relativeUrl: "data:image/png,gone", expiresAt: 1 };
  const outside = (name: string) => (
    <ChatMarkdown cwd="/repo" threadRef={threadRef} text={`![Diagram](/tmp/${name}.svg)`} />
  );
  mint.mockResolvedValueOnce(broken).mockResolvedValue(assetResult("kept"));
  await using screen = await renderInRegistry(env.registry, outside("kept"));
  await vi.waitFor(() => expect(renderedImage(screen.container)).toBe(imageUrl("kept")));
  expect(mint).toHaveBeenCalledTimes(2);

  mint.mockReset().mockResolvedValue(broken);
  await screen.update(outside("lost"));
  await vi.waitFor(() => expect(mint).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(screen.container.textContent).toContain("Image unavailable"));
  expect(mint).toHaveBeenCalledTimes(2);
});

// regression: 479dfd46d1 fix(upstream): compose workspace image refresh with Scient cards
it("shows the latest workspace edit for images after a pending initial request", async () => {
  using env = setup();
  let resolvePending!: (value: AssetCreateUrlResult) => void;
  const pending = new Promise<AssetCreateUrlResult>((resolve) => {
    resolvePending = resolve;
  });
  await using screen = await renderInRegistry(env.registry, null);

  mint.mockReturnValueOnce(pending).mockResolvedValue(assetResult("latest"));
  await screen.update(markdown("m1"));
  const callsBeforeEdits = mint.mock.calls.length;
  await screen.update(markdown("m2"));
  await screen.update(markdown("m3"));
  expect(mint).toHaveBeenCalledTimes(callsBeforeEdits);

  await act(async () => {
    resolvePending(assetResult("before-edits"));
    await pending;
  });

  expect(renderedImage(screen.container)).toBe(imageUrl("latest"));
  expect(mint).toHaveBeenCalledTimes(callsBeforeEdits + 1);
  await screen.update(markdown("m3"));
  expect(mint).toHaveBeenCalledTimes(callsBeforeEdits + 1);
});

it.each([
  {
    name: "home media on its actual host",
    answer: { _tag: "literal", path: EnvironmentFilePath.make("/home/host/Downloads/image.png") },
    panelPath: null,
    mediaPath: "/home/host/Downloads/image.png",
  },
  {
    name: "home media inside the workspace",
    answer: { _tag: "literal", path: EnvironmentFilePath.make("/repo/Downloads/image.png") },
    panelPath: "Downloads/image.png",
    mediaPath: null,
  },
  {
    name: "a recovered media file",
    answer: {
      _tag: "recovered",
      path: EnvironmentFilePath.make("moved/image.png"),
      missingPath: EnvironmentFilePath.make("/home/host/Downloads/image.png"),
    },
    panelPath: "moved/image.png",
    mediaPath: null,
  },
] satisfies Array<{
  name: string;
  answer: EnvironmentFileLinkResolution;
  panelPath: string | null;
  mediaPath: string | null;
}>)("routes $name without client-home authority or the wrong viewer", async (scenario) => {
  using env = setup();
  const previousPanel = useRightPanelStore.getState();
  using _panel = {
    [Symbol.dispose]: () => useRightPanelStore.setState(previousPanel, true),
  };
  fileResolution.mockReturnValue(scenario.answer);
  using requests = vi.spyOn(assetEnvironment, "createUrl");
  const finished = deferred<void>();
  const originalOpen = useRightPanelStore.getState().openFile;
  using opened = vi
    .spyOn(useRightPanelStore.getState(), "openFile")
    .mockImplementation((...args) => {
      originalOpen(...args);
      finished.resolve();
    });
  const expanded = vi.fn(() => finished.resolve());
  await using screen = await renderInRegistry(
    env.registry,
    <ChatMarkdown
      cwd="/repo"
      threadRef={threadRef}
      text="[Open image](~/Downloads/image.png)"
      onImageExpand={expanded}
    />,
  );
  await act(async () => {
    screen.container.querySelector<HTMLAnchorElement>('a[href="~/Downloads/image.png"]')!.click();
    await finished.promise;
  });

  expect(fileResolutionRequest).toHaveBeenCalledExactlyOnceWith({
    environmentId: threadRef.environmentId,
    input: { workspaceRoot: "/repo", path: "~/Downloads/image.png", changedPaths: [] },
  });
  if (scenario.mediaPath) {
    expect(opened).not.toHaveBeenCalled();
    expect(expanded).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        images: [expect.objectContaining({ src: imageUrl("updated") })],
      }),
    );
    expect(requests).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        resource: { _tag: "media-file", path: scenario.mediaPath, threadId: threadRef.threadId },
      },
    });
    expect(mint).toHaveBeenCalledOnce();
  } else {
    expect(opened).toHaveBeenCalledExactlyOnceWith(threadRef, scenario.panelPath);
    expect(expanded).not.toHaveBeenCalled();
    expect(mint).not.toHaveBeenCalled();
  }
});
