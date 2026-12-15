import { render } from "../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { it, expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { DatabaseStorageNotice } from "./DatabaseStorageNotice";
import { SettingsSection, SettingsRow } from "./settingsLayout";

const state = vi.hoisted(() => ({
  command: vi.fn(async () => ({ _tag: "Success" })),
  activity: "working",
  mode: "auto",
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const permission = Atom.make(true);
  const status = {
    databaseBytes: 10 * 1024 ** 3,
    reclaimableBytes: 2 * 1024 ** 3,
    incrementalVacuumEnabled: false,
    canReclaim: true,
    compactCommand: "scient doctor",
    history: {
      get activity() {
        return state.activity;
      },
      get pacing() {
        if (state.mode === "legacy") return undefined;
        const requested = state.mode === "boost" || state.mode === "blocked";
        return {
          requested,
          blocked: state.mode === "blocked",
          speed: requested ? "boost" : "background",
          phase: requested ? "turn_items" : "history",
          reclaimed: requested ? 64 * 1024 ** 2 : 0,
          ...(requested && { minutes: 3 }),
        };
      },
      packed: 24519,
      removed: 100,
      skipped: 0,
      avoided: 1024 ** 3,
    },
  };
  const result = Atom.make({ _tag: "Success", value: status, waiting: false });
  const recommendations = Atom.make([{ environmentId: "host", status }]);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      databaseStorage: (() => result) as never,
      databaseCompactionRecommendations: (() => recommendations) as never,
      reclaimDatabaseSpace: {
        ...actual.serverEnvironment.reclaimDatabaseSpace,
        permissionAtom: () => permission,
      },
      optimizeHistory: { permissionAtom: () => permission } as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.command) as never,
}));

it("shows online maintenance separately from a restart to reclaim pages", async () => {
  await using screen = await render(
    <RegistryProvider>
      <div
        style={{
          background: "var(--background)",
          color: "var(--foreground)",
          maxWidth: "760px",
          margin: "0 auto",
          padding: "16px",
        }}
      >
        <SettingsSection id="storage-artifacts" title="Artifacts and logs">
          <SettingsRow title="Delete old rotated logs" status="Never" />
        </SettingsSection>
        <DatabaseStorageNotice
          environments={[{ environmentId: EnvironmentId.make("host"), label: "This Mac" }]}
        />
      </div>
    </RegistryProvider>,
  );
  await expect.element(screen.getByText("Reclaim freed database space")).toBeVisible();
  const pause = screen.getByRole("button", { name: "Pause" });
  await expect.element(pause).toBeVisible();
  await expect.element(screen.getByText("Optimizing history")).toBeVisible();
  const dir = import.meta.env.VITE_SCIENT_STORAGE_SHOTS;
  if (dir) {
    await pause.element().focus();
    for (const width of [820, 360]) {
      await page.viewport(width, 660);
      for (const theme of ["light", "dark"]) {
        document.documentElement.classList.toggle("dark", theme === "dark");
        await page.screenshot({
          path: dir + "/" + width + "-" + theme + ".png",
          element: screen.container,
        });
      }
    }
    document.documentElement.classList.remove("dark");
  }
  await pause.click();
  expect(state.command).toHaveBeenCalledWith({ environmentId: "host", input: { action: "pause" } });
});

it.each(["low-space", "checkpoint", "unavailable", "retry"])(
  "lets the user pause while waiting for %s",
  async (activity) => {
    state.activity = activity;
    try {
      await using screen = await render(
        <RegistryProvider>
          <DatabaseStorageNotice
            environments={[{ environmentId: EnvironmentId.make("host"), label: "This Mac" }]}
          />
        </RegistryProvider>,
      );
      await screen.getByRole("button", { name: "Pause" }).click();
      expect(state.command).toHaveBeenLastCalledWith({
        environmentId: "host",
        input: { action: "pause" },
      });
    } finally {
      state.activity = "working";
    }
  },
);

it.each([
  ["idle", "auto", "Pause", "pause", "Automatic"],
  ["working", "auto", "Optimize now", "boost", "Optimizing history"],
  ["working", "boost", "Return to automatic", "automatic", "About 3 min left in this step"],
  ["working", "boost", "Pause", "pause", "64.0 MB returned to disk this session"],
  ["paused", "auto", "Resume", "optimize", "Paused"],
  ["paused", "blocked", "Resume", "optimize", "Paused"],
  ["complete", "auto", "Rescan", "optimize", "Up to date"],
  ["working", "blocked", "Pause", "pause", "Waiting for the host’s power settings"],
  ["unavailable", "blocked", "Pause", "pause", "Waiting for the host’s power settings"],
  ["complete", "legacy", "Optimize now", "optimize", "Up to date"],
])(
  "sends %s / %s / %s to the selected server",
  async (activity, mode, label, action, description) => {
    state.activity = activity;
    state.mode = mode;
    try {
      await using screen = await render(
        <RegistryProvider>
          <div
            style={{
              background: "var(--background)",
              color: "var(--foreground)",
              maxWidth: "760px",
              margin: "0 auto",
              padding: "16px",
            }}
          >
            <DatabaseStorageNotice
              environments={[{ environmentId: EnvironmentId.make("host"), label: "This Mac" }]}
            />
          </div>
        </RegistryProvider>,
      );
      await expect.element(screen.getByText(description, { exact: false })).toBeVisible();
      if (mode === "blocked") {
        expect(screen.container.textContent).not.toContain("Accelerated");
        expect(screen.container.textContent).not.toContain("min left");
      }
      if (activity === "idle") expect(screen.container.textContent).not.toContain("Rescan");
      const button = screen.getByRole("button", { name: label, exact: true });
      const dir = import.meta.env.VITE_SCIENT_STORAGE_SHOTS;
      if (dir && mode !== "legacy") {
        for (const width of [360, 820]) {
          await page.viewport(width, 660);
          await button.element().focus();
          await page.screenshot({
            path: dir + "/" + width + "-" + activity + "-" + action + ".png",
            element: screen.container,
          });
        }
      }
      await button.click();
      expect(state.command).toHaveBeenLastCalledWith({ environmentId: "host", input: { action } });
    } finally {
      state.activity = "working";
      state.mode = "auto";
    }
  },
);
