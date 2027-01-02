import { vi } from "vite-plus/test";

// For Node tests that open windows: these real packages load once per file, because Vitest keeps a
// mock factory's result across vi.resetModules(). Leave out any whose module state windows must not
// share, such as composer-editor/draft-history-cache. Not in scientAppWindows.ts: browser tests use
// it, and Chromium cannot mock a module that is already loaded.
vi.mock(import("@t3tools/client-runtime/composer-editor/inline-context-references"), (load) =>
  load(),
);
vi.mock(import("@t3tools/client-runtime/connection"), (load) => load());
vi.mock(import("@t3tools/client-runtime/environment"), (load) => load());
vi.mock(import("@t3tools/client-runtime/errors"), (load) => load());
vi.mock(import("@t3tools/client-runtime/file-preview"), (load) => load());
vi.mock(import("@t3tools/client-runtime/model-traits"), (load) => load());
vi.mock(import("@t3tools/client-runtime/provider-clients"), (load) => load());
vi.mock(import("@t3tools/client-runtime/provider-instance-settings"), (load) => load());
vi.mock(import("@t3tools/client-runtime/source-control-clients"), (load) => load());
vi.mock(import("@t3tools/client-runtime/state/attachments"), (load) => load());
vi.mock(import("@t3tools/client-runtime/state/peerLinks"), (load) => load());
vi.mock(import("@t3tools/contracts/chatAttachment"), (load) => load());
vi.mock(import("@t3tools/contracts/composerContext"), (load) => load());
vi.mock(import("@t3tools/contracts/environmentHttp"), (load) => load());
vi.mock(import("@t3tools/contracts/ipc"), (load) => load());
vi.mock(import("@t3tools/contracts/orchestrationV2"), (load) => load());
vi.mock(import("@t3tools/contracts/preview"), (load) => load());
vi.mock(import("@t3tools/contracts/relay"), (load) => load());
vi.mock(import("@t3tools/contracts/rpc"), (load) => load());
vi.mock(import("@t3tools/contracts/server"), (load) => load());
vi.mock(import("@t3tools/contracts/settings"), (load) => load());
vi.mock(import("@t3tools/shared/composerContextReferences"), (load) => load());
vi.mock(import("@t3tools/shared/keybindings"), (load) => load());
vi.mock(import("@t3tools/shared/serverSettings"), (load) => load());
