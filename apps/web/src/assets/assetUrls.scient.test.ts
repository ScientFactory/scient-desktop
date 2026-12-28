import {
  AuthFilesystemReadScope,
  EnvironmentAuthorizationError,
  type AuthSessionState,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

const state = vi.hoisted(() => ({
  session: null as Pick<AuthSessionState, "authenticated" | "scopes"> | null,
  phase: "connected" as "connected" | "offline",
  assetAtom: {},
  mint: vi.fn(),
  assetQuery: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("react", () => ({
  useCallback: <A>(callback: A) => callback,
  useRef: <A>(initial: A) => ({ current: initial }),
  useState: <A>(initial: () => A) => [initial(), () => undefined],
  useLayoutEffect: (effect: () => void) => effect(),
  useInsertionEffect: (effect: () => void) => effect(),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomRefresh: () => state.refresh,
  useAtomValue: (atom: unknown) =>
    atom === state.assetAtom
      ? AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 })
      : AsyncResult.initial(false),
}));
vi.mock("~/state/session", () => ({
  usePreparedConnection: () => ({ _tag: "Some", value: { httpBaseUrl: "https://host.test" } }),
  readEnvironmentScope: (_environmentId: string, scope: AuthEnvironmentScope) =>
    state.session?.authenticated === true && state.session.scopes?.includes(scope) === true,
}));
vi.mock("~/state/filesystem", async () => {
  const { resolveFilesystemReadAccess } = await import("@t3tools/client-runtime/state/filesystem");
  return {
    useFilesystemReadAccess: () =>
      resolveFilesystemReadAccess({
        isCatalogReady: true,
        connection: { phase: state.phase, error: null },
        session: state.session,
        sessionError: null,
      }),
  };
});
// The connection phase only serves T3's retained-image hook, which these cases do not render.
vi.mock("~/state/presentation", () => ({
  environmentPresentations: { connectionPhaseAtom: () => state.assetAtom },
}));
vi.mock("~/state/assets", () => ({
  assetEnvironment: { createUrl: state.assetQuery },
}));
vi.mock("~/state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.mint }));

import { useAssetUrlRefresh, useAssetUrlState } from "./assetUrls";

const environmentId = EnvironmentId.make("asset-environment");
const threadId = ThreadId.make("asset-thread");
const resource = { _tag: "media-file", threadId, path: "/repo/image.png" } as const;

beforeEach(() => {
  state.session = null;
  state.phase = "connected";
  state.assetQuery.mockReset().mockReturnValue(state.assetAtom);
  state.mint
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 }));
});

it("keeps a host file loading until its file grant resolves", () => {
  expect(useAssetUrlState(environmentId, resource)).toEqual({
    _tag: "Loading",
    refresh: state.refresh,
  });
  expect(state.assetQuery).not.toHaveBeenCalled();

  state.session = { authenticated: true, scopes: [AuthFilesystemReadScope] };
  expect(useAssetUrlState(environmentId, resource)).toEqual({
    _tag: "Success",
    expiresAt: 1,
    refresh: state.refresh,
    url: "https://host.test/api/assets/image.png",
  });
});

it("hides host assets with a denied grant while preserving attachments", () => {
  state.session = { authenticated: true, scopes: [] };
  expect(useAssetUrlState(environmentId, resource)).toEqual({
    _tag: "Failure",
    refresh: state.refresh,
    reason: "missing-file-access",
  });
  expect(state.assetQuery).not.toHaveBeenCalled();
  expect(useAssetUrlState(environmentId, { _tag: "attachment", attachmentId: "upload" })).toEqual({
    _tag: "Success",
    expiresAt: 1,
    refresh: state.refresh,
    url: "https://host.test/api/assets/image.png",
  });
});

it("stops waiting for an unresolved grant when the connection is offline", () => {
  state.phase = "offline";
  expect(useAssetUrlState(environmentId, resource)).toEqual({
    _tag: "Failure",
    refresh: state.refresh,
  });
  expect(state.assetQuery).not.toHaveBeenCalled();
});

it("rechecks host-file access before and after an explicit refresh", async () => {
  await expect(useAssetUrlRefresh(environmentId, resource)()).resolves.toBeNull();
  expect(state.mint).not.toHaveBeenCalled();
  state.session = { authenticated: true, scopes: [AuthFilesystemReadScope] };
  await expect(useAssetUrlRefresh(environmentId, resource)()).resolves.toBe(
    "https://host.test/api/assets/image.png",
  );
  expect(state.mint).toHaveBeenCalledWith({ environmentId, input: { resource } });

  const denied = new EnvironmentAuthorizationError({
    message: "This connection cannot read host files.",
    requiredScope: AuthFilesystemReadScope,
  });
  state.mint.mockResolvedValue(AsyncResult.failure(Cause.fail(denied)));
  await expect(useAssetUrlRefresh(environmentId, resource)()).rejects.toBe(denied);
});

it("discards a refreshed host URL if its read grant is revoked while minting", async () => {
  state.session = { authenticated: true, scopes: [AuthFilesystemReadScope] };
  state.mint.mockImplementationOnce(async () => {
    state.session = { authenticated: true, scopes: [] };
    return AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 });
  });
  await expect(useAssetUrlRefresh(environmentId, resource)()).resolves.toBeNull();
  expect(state.mint).toHaveBeenCalledOnce();
});
