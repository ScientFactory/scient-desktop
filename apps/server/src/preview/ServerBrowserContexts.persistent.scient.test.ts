// oxlint-disable effecttsgo/node-builtin-import -- Real disposable host state and Chromium profiles.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { chromium, type BrowserContext } from "playwright-core";
import { expect, it, vi } from "vite-plus/test";

import { PersistentBindingStore } from "../scient/browser/PersistentBrowserBinding.ts";
import { ServerBrowserContexts } from "./ServerBrowserContexts.ts";

const origin = "https://session.example.test";
const key = "task:daily-report";

async function visit(context: BrowserContext, path: "/login" | "/report") {
  const page = await context.newPage();
  await page.route("**/*", async (route) => {
    if (route.request().url() !== origin + path) return route.abort();
    if (path === "/login") {
      // No expiry. Only the HttpOnly session is eligible for the server's retention sweep.
      return route.fulfill({
        contentType: "text/html",
        headers: { "Set-Cookie": "session=work; HttpOnly; Secure; SameSite=Lax; Path=/" },
        body: "<script>document.cookie = 'temporary=tab; Secure; Path=/'</script>",
      });
    }
    return route.fulfill({ body: (await route.request().headerValue("cookie")) ?? "anonymous" });
  });
  await page.goto(origin + path);
  return page.locator("body").innerText();
}

it("keeps the task's session across host restarts only in its bound profile and refuses it after Clear", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-server-host-"));
  const file = NodePath.join(root, "persistent-bindings.json");
  const launch = vi.fn(chromium.launchPersistentContext.bind(chromium));
  const start = () => {
    const contexts = new ServerBrowserContexts({
      profilesDir: NodePath.join(root, "profiles"),
      executable: async () => chromium.executablePath(),
      env: { HOME: root, USERPROFILE: root, T3CODE_SERVER_BROWSER_SANDBOX: "0" },
      chrome: { version: "157.0.8103.78", platform: "linux" },
      browserType: {
        launch: () => {
          throw new Error("A bound task must not launch a shared browser");
        },
        // CI installs only Playwright's headless shell. Let Playwright resolve that executable.
        launchPersistentContext: (directory, requested) => {
          const { executablePath: _, ...options } = requested ?? {};
          return launch(directory, {
            ...options,
            serviceWorkers: "block",
            args: [...(options.args ?? []), "--host-resolver-rules=MAP * ~NOTFOUND"],
          });
        },
      },
    });
    contexts.setGenerations(new Map());
    return contexts;
  };
  const restore = () =>
    new PersistentBindingStore(file).bind(key, () => {
      throw new Error("An existing task must not select a new store");
    });

  let host = start();
  try {
    const original = await new PersistentBindingStore(file).bind(key, () =>
      host.bindingFor("work"),
    );
    // regression: told to stop, the server lost its tabs with Chromium, which Playwright closes on
    // the same signal, before it could save them.
    const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
    const listeners = () => signals.map((signal) => process.listenerCount(signal));
    const before = listeners();
    const work = await host.boundContext(original);
    expect(listeners()).toEqual(before);
    await visit(work, "/login");
    expect((await work.cookies(origin)).map((cookie) => cookie.name).sort()).toEqual([
      "session",
      "temporary",
    ]);
    await expect
      .poll(
        async () =>
          (await work.cookies(origin)).find((cookie) => cookie.name === "session")?.expires,
        { timeout: 5_000 },
      )
      .toBeGreaterThan(0);
    await host.close();

    host = start();
    const restored = await restore();
    expect(restored).toEqual(original);
    expect(await visit(await host.boundContext(restored), "/report")).toBe("session=work");
    const home = await host.boundContext(await host.bindingFor("home"));
    expect(await visit(home, "/report")).toBe("anonymous");
    await host.clearProfile("work");
    await host.close();

    host = start();
    const replacement = await host.bindingFor("work");
    expect(replacement.storeId).not.toBe(original.storeId);
    launch.mockClear();
    await expect(host.boundContext(await restore())).rejects.toMatchObject({
      detail: { failureClass: "persistent_binding", reason: "cleared" },
    });
    expect(launch).not.toHaveBeenCalled();
    expect(await visit(await host.boundContext(replacement), "/report")).toBe("anonymous");
  } finally {
    await host.close();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
