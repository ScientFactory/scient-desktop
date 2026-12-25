import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { render } from "./render";

type AppRouter = ReturnType<typeof getRouter>;

/**
 * Loads the code of the routes `path` opens. Awaited at the top of a file, it keeps that load,
 * most of a first open on a slow machine, off the test's clock.
 */
export async function loadAppCode(path: string) {
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  const { matchedRoutes } = router.getMatchedRoutes(path);
  await Promise.all(matchedRoutes.map((route) => router.loadRouteChunk(route)));
}

/**
 * Boots the whole app at `path`, with onboarding done. Install the fake environment first.
 * `beforeRender` gets the loaded router, for a test that watches where the first render goes.
 */
export async function openApp(path: string, beforeRender?: (router: AppRouter) => void) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  beforeRender?.(router);
  // AppRoot brings its own router.
  return { ...(await render(<AppRoot router={router} />, { router: false })), router };
}
