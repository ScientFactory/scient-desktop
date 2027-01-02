// Setup for the files in skippedOnLinux.json. Every case in them is skipped there, so they share
// processes: starting one for each only loads modules. A skipped case runs no hook.
import { beforeEach } from "vite-plus/test";

beforeEach(({ task }) => {
  throw new Error(
    `"${task.name}" runs on Linux now, so this file needs a process of its own. ` +
      "Remove the file from apps/server/src/testUtils/skippedOnLinux.json.",
  );
});
