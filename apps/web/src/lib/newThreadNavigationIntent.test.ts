import { describe, expect, it } from "vite-plus/test";

import { createNewThreadNavigationIntentCoordinator } from "./newThreadNavigationIntent";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function claim(
  coordinator: ReturnType<typeof createNewThreadNavigationIntentCoordinator>,
  kind: "automatic" | "explicit" = "explicit",
  scope = "route-1",
) {
  return coordinator.claim({ kind, scope });
}

describe("new-thread navigation intents", () => {
  it("keeps the latest choice when several selections resolve out of order", async () => {
    const coordinator = createNewThreadNavigationIntentCoordinator();
    const first = deferred();
    const second = deferred();
    const third = deferred();
    const commits: string[] = [];

    const run = async (name: string, pending: Promise<void>) => {
      const intent = claim(coordinator);
      await pending;
      if (intent.isCurrent()) commits.push(name);
    };

    const firstRun = run("first", first.promise);
    const secondRun = run("second", second.promise);
    const thirdRun = run("third", third.promise);

    second.resolve();
    await secondRun;
    first.resolve();
    await firstRun;
    third.resolve();
    await thirdRun;

    expect(commits).toEqual(["third"]);
  });

  it("never lets an automatic rerender overtake an explicit choice in the same route visit", () => {
    const coordinator = createNewThreadNavigationIntentCoordinator();
    const selectedProject = claim(coordinator);
    const restartedLanding = claim(coordinator, "automatic");

    expect(selectedProject.isCurrent()).toBe(true);
    expect(restartedLanding.isCurrent()).toBe(false);
  });

  it("allows automatic landing again in a later route visit", () => {
    const coordinator = createNewThreadNavigationIntentCoordinator();
    const selectedProject = claim(coordinator, "explicit", "route-1");
    const laterLanding = claim(coordinator, "automatic", "route-2");

    expect(selectedProject.isCurrent()).toBe(false);
    expect(laterLanding.isCurrent()).toBe(true);
  });

  it("invalidates pending work when its route starts navigating", () => {
    const coordinator = createNewThreadNavigationIntentCoordinator();
    const automaticLanding = claim(coordinator, "automatic");

    expect(automaticLanding.isCurrent()).toBe(true);
    coordinator.invalidate();
    expect(automaticLanding.isCurrent()).toBe(false);

    const explicitSelection = claim(coordinator);
    expect(explicitSelection.isCurrent()).toBe(true);
    coordinator.invalidate();
    expect(explicitSelection.isCurrent()).toBe(false);
  });
});
