import "../../index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { render } from "../../../test/render";
import { useUniversityCover, useUniversityRestart } from "./UniversitySignInCover";

const cards = vi.hoisted(() => [] as unknown[]);
vi.mock("./useAccounts", () => ({
  useAccounts: () => ({
    data: {
      handoffs: cards,
      accounts: [
        {
          accountId: "acc_huji_restart",
          name: "Hebrew University",
          details: {
            kind: "website",
            sites: ["huji.ac.il"],
            institution: {
              name: "Hebrew University",
              entityId: "https://idp.huji.ac.il/openathens",
              domain: "huji.ac.il",
            },
          },
        },
      ],
      attempts: [
        {
          attemptId: "a",
          threadId: "thread-restart",
          tabId: "tab-signing-in",
          accountId: "acc_huji_restart",
          state: "person",
        },
      ],
    },
  }),
}));

const threadRef = {
  environmentId: EnvironmentId.make("synthetic"),
  threadId: ThreadId.make("thread-restart"),
} as ScopedThreadRef;

function Restart({ tabId }: { tabId: string }) {
  return <output>{useUniversityRestart(threadRef, tabId, "https://idp.huji.ac.il/")}</output>;
}

it("starts the Chrome window at the university's entry route, not its identity provider", async () => {
  await using _screen = await render(
    <>
      <Restart tabId="tab-signing-in" />
      <Restart tabId="tab-elsewhere" />
    </>,
  );
  await expect
    .element(page.getByText("https://my.openathens.net/auth?", { exact: false }))
    .toBeVisible();
  // Another tab's refusal restarts where Google's refusal said.
  await expect.element(page.getByText("https://idp.huji.ac.il/", { exact: true })).toBeVisible();
});

function Cover({ tabId, url }: { tabId: string; url: string }) {
  return <output>{useUniversityCover(threadRef, tabId, url) ?? "Visible"}</output>;
}
it("covers publisher returns only on the sign-in tab and leaves the identity page visible", async () => {
  await using screen = await render(<Cover tabId="tab-signing-in" url="https://www.nature.com/" />);
  await expect.element(page.getByText("Hebrew University")).toBeVisible();
  await screen.rerender(<Cover tabId="tab-elsewhere" url="https://www.nature.com/" />);
  await expect.element(page.getByText("Visible")).toBeVisible();
  await screen.rerender(<Cover tabId="tab-signing-in" url="https://idp.huji.ac.il/" />);
  await expect.element(page.getByText("Visible")).toBeVisible();
});

it("an actionable institution picker stays visible, even when the return follows immediately", async () => {
  cards.push({
    threadId: threadRef.threadId,
    accountId: "acc_huji_restart",
    tabId: "tab-signing-in",
  });
  try {
    await using screen = await render(
      <Cover tabId="tab-signing-in" url="https://fsso.springer.com/" />,
    );
    await expect.element(page.getByText("Visible")).toBeVisible();
    await screen.rerender(<Cover tabId="tab-signing-in" url="https://www.nature.com/" />);
    await expect.element(page.getByText("Hebrew University")).toBeVisible();
  } finally {
    cards.length = 0;
  }
});
