import "~/index.css";
import "./accounts.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopChromeSignInResult } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { act, render, stubGlobal } from "../../../test/render";
import { useChromeSignIn } from "./ChromeSignIn";

const state = vi.hoisted(() => ({
  toast: vi.fn(),
  recorded: vi.fn(),
  noted: vi.fn(),
  intoMain: vi.fn(),
}));
vi.mock("~/components/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/ui/toast")>()),
  toastManager: { add: state.toast },
}));
vi.mock("../analytics/accountBrowserAnalytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../analytics/accountBrowserAnalytics")>()),
  beginAccountBrowserObservation: () => ({ context: "consent", record: state.recorded }),
}));
vi.mock("./googleCopyObservation", () => ({ noteGoogleCopy: state.noted }));
vi.mock("./importedSessions", () => ({ recordImportedSessions: async () => undefined }));
vi.mock("./mainFill", () => ({ chromeSignInIntoMain: state.intoMain }));

const environmentId = EnvironmentId.make("synthetic");
const work = { id: "profile-work", name: "Work" };
const main = { id: DEFAULT_BROWSER_PROFILE_ID, name: "Main" };

function Harness(props: {
  profile: typeof work & { expectedGoogle?: readonly string[] };
  url?: string;
  purpose?: "google" | "site";
  onCopied?: () => void;
}) {
  const chromeSignIn = useChromeSignIn(environmentId);
  return (
    <>
      <button
        type="button"
        onClick={() => chromeSignIn.start(props.profile, props.url, props.purpose, props.onCopied)}
      >
        Start
      </button>
      {chromeSignIn.dialog}
      <output>{chromeSignIn.dialog ? "card open" : "no card"}</output>
    </>
  );
}

function setup(googleSessions = vi.fn()) {
  state.toast.mockReset();
  state.recorded.mockReset();
  state.noted.mockReset();
  state.intoMain.mockReset();
  const result = Promise.withResolvers<DesktopChromeSignInResult>();
  const chromeSignIn = vi.fn((_input: { attemptId: string }) => result.promise);
  const endChromeSignIn = vi.fn(async (_keep: boolean) => true);
  state.intoMain.mockImplementation(() => result.promise);
  const chromeSignInBrowser = vi.fn(async () => ({ name: "Edge", canQuit: true }));
  const bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getClientPlatform: () => "win32",
    accounts: {
      googleSessions,
      chromeSignIn,
      chromeSignInBrowser,
      endChromeSignIn,
    },
  });
  return {
    result,
    chromeSignIn,
    chromeSignInBrowser,
    endChromeSignIn,
    [Symbol.dispose]: () => bridge[Symbol.dispose](),
  };
}

/** Runs one window to its result; what the person was told and the run's one observation. */
async function finish(f: ReturnType<typeof setup>, result: DesktopChromeSignInResult) {
  f.result.resolve(result);
  // The report follows the dialog's closing in the same turn.
  await expect.element(page.getByRole("heading", { name: /^Sign in in / })).not.toBeInTheDocument();
  expect(state.recorded).toHaveBeenCalledOnce();
  return {
    toast: state.toast.mock.calls[0]?.[0] as { type: string; title: string } | undefined,
    observed: state.recorded.mock.calls[0]![1] as Record<string, string>,
  };
}

it("still cancels after Done, for a browser that doesn't quit", async () => {
  using f = setup();
  await using _screen = await render(<Harness profile={work} />);
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Bringing it into Work…" })).toBeDisabled();
  const cancel = page.getByRole("button", { name: "Cancel" });
  await expect.element(cancel).toBeEnabled();
  await cancel.click();
  // Both name the same attempt, the one the sign-in was started with.
  const { attemptId } = f.chromeSignIn.mock.calls[0]![0];
  expect(f.endChromeSignIn.mock.calls).toEqual([
    [true, attemptId],
    [false, attemptId],
  ]);
  // regression: the card stayed until the window was cleaned up; one click now closes it.
  await expect.element(page.getByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  const { observed } = await finish(f, { outcome: "cancelled", browser: "Edge" });
  expect(observed).toMatchObject({ variant: "cancelled" });
});

it("leaves a newer sign-in's card open when an older one's result comes in (round 6c)", async () => {
  using f = setup();
  // The first copy was being written: its Cancel is refused, and its card goes at once.
  f.endChromeSignIn.mockImplementation(async (keep: boolean) => keep);
  const first = Promise.withResolvers<DesktopChromeSignInResult>();
  const second = Promise.withResolvers<DesktopChromeSignInResult>();
  f.chromeSignIn
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  await using _screen = await render(<Harness profile={work} />);
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.element(page.getByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  // The person starts again; then the first copy ends.
  await page.getByRole("button", { name: "Start" }).click();
  await expect.element(page.getByRole("heading", { name: "Sign in in Edge" })).toBeVisible();
  // Its notice is the last thing it does, after closing its own card; act flushes what it did.
  await act(async () => {
    first.resolve({ outcome: "copied", browser: "Edge", sites: ["x.org"] });
    await expect.poll(() => state.toast.mock.calls.length).toBe(1);
  });
  // regression: the old result closed the new card.
  expect(page.getByText("card open").elements()).toHaveLength(1);
  second.resolve({ outcome: "cancelled", browser: "Edge" });
  await expect.element(page.getByRole("heading", { name: /^Sign in in / })).not.toBeInTheDocument();
});

it("never reports a copy Google refused or couldn't be asked about as a success", async () => {
  for (const [google, type] of [
    ["rejected", "error"],
    ["unknown", "info"],
    ["accepted", "success"],
  ] as const) {
    using f = setup();
    await using _screen = await render(<Harness profile={work} />);
    await page.getByRole("button", { name: "Start" }).click();
    const { toast, observed } = await finish(f, {
      outcome: "copied",
      browser: "Google Chrome",
      sites: ["google.com"],
      google,
    });
    expect(toast?.type).toBe(type);
    expect(observed).toMatchObject({ variant: "copied", browser: "chrome", google });
    // Google's cookies went into a profile with no working Google session: a copy to follow.
    expect(state.noted).toHaveBeenCalledWith(
      environmentId,
      work.id,
      "browser_window",
      expect.objectContaining({ context: "consent" }),
    );
  }
});

it("tells its caller only when the window copied a sign-in", async () => {
  for (const [result, called] of [
    [{ outcome: "copied", browser: "Edge", sites: ["overleaf.com"] }, true],
    [{ outcome: "nothing", browser: "Edge" }, false],
  ] as const) {
    using f = setup();
    const onCopied = vi.fn();
    await using _screen = await render(<Harness profile={work} onCopied={onCopied} />);
    await page.getByRole("button", { name: "Start" }).click();
    await finish(f, result);
    expect(onCopied).toHaveBeenCalledTimes(called ? 1 : 0);
  }
});

it("doesn't follow a copy over a Google session the profile already had", async () => {
  using f = setup();
  await using _screen = await render(<Harness profile={work} />);
  await page.getByRole("button", { name: "Start" }).click();
  await finish(f, {
    outcome: "copied",
    browser: "Edge",
    sites: ["google.com"],
    google: "accepted",
    googleHeldBefore: true,
  });
  expect(state.noted).not.toHaveBeenCalled();
});

it("reports a copy into Main that kept one of Main's own sign-ins as partial", async () => {
  using f = setup();
  await using _screen = await render(<Harness profile={main} />);
  await page.getByRole("button", { name: "Start" }).click();
  const { toast, observed } = await finish(f, {
    outcome: "copied",
    browser: "Edge",
    sites: ["google.com", "overleaf.com"],
    main: {
      units: [
        { sites: ["google.com"], outcome: "copied" },
        { sites: ["overleaf.com"], outcome: "conflict" },
      ],
      unsupported: 0,
    },
    google: "accepted",
  });
  expect(toast?.type).toBe("info");
  expect(toast?.title).toContain("overleaf.com");
  expect(observed).toMatchObject({ variant: "partial", google: "accepted" });
  expect(f.chromeSignIn).not.toHaveBeenCalled();
  expect(state.intoMain).toHaveBeenCalledWith(
    environmentId,
    "https://accounts.google.com/",
    expect.any(String),
  );
  expect(state.noted).toHaveBeenCalledWith(
    environmentId,
    DEFAULT_BROWSER_PROFILE_ID,
    "browser_window",
    expect.objectContaining({ context: "consent" }),
  );
});

it("focuses Done when the person comes back to Scient, so Enter finishes the window (round 6m)", async () => {
  using f = setup();
  await using _screen = await render(<Harness profile={work} />);
  await page.getByRole("button", { name: "Start" }).click();
  const done = page.getByRole("button", { name: "Done", exact: true });
  await expect.element(done).toHaveFocus();
  // The person worked in the browser's window, then comes back.
  (page.getByRole("button", { name: "Cancel" }).element() as HTMLElement).focus();
  window.dispatchEvent(new FocusEvent("focus"));
  // regression: Scient came back with nothing to say the window had to be finished.
  await expect.element(done).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  const { attemptId } = f.chromeSignIn.mock.calls[0]![0];
  expect(f.endChromeSignIn).toHaveBeenCalledWith(true, attemptId);
  await finish(f, { outcome: "nothing", browser: "Edge" });
});

it("records only the host on cancellation and never signals a copy", async () => {
  for (const [url, purpose, site] of [
    [
      "https://person:secret@Portal.Example.org:8443/login?next=/me#x",
      "site",
      "portal.example.org",
    ],
    [undefined, undefined, "google.com"],
  ] as const) {
    using f = setup();
    const onCopied = vi.fn();
    const props = url === undefined ? {} : { url, purpose: "site" as const };
    await using _screen = await render(<Harness profile={work} onCopied={onCopied} {...props} />);
    await page.getByRole("button", { name: "Start" }).click();
    const { observed } = await finish(f, { outcome: "cancelled", browser: "Edge" });
    expect(onCopied).not.toHaveBeenCalled();
    expect(observed).toEqual({
      variant: "cancelled",
      browser: "edge",
      purpose: purpose ?? "google",
      google: "none",
      site,
    });
  }
});

it.each([true, false])(
  "does not report the wrong Google address as recovered (acceptance reported: %s)",
  async (accepted) => {
    const read = vi.fn().mockResolvedValue([{ email: "different@example.org", valid: true }]);
    using f = setup(read);
    await using _screen = await render(
      <Harness profile={{ ...work, expectedGoogle: ["work@example.org"] }} />,
    );
    await page.getByRole("button", { name: "Start" }).click();
    await finish(f, {
      outcome: "copied",
      browser: "Edge",
      sites: ["google.com"],
      ...(accepted ? { google: "accepted" as const } : {}),
    });
    await vi.waitFor(() =>
      expect(state.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", description: "work@example.org" }),
      ),
    );
    expect(read).toHaveBeenCalledExactlyOnceWith(work.id, environmentId);
  },
);

it("reports other conflicts and finishes the copy when Google cannot be confirmed", async () => {
  const copied = vi.fn();
  using f = setup(vi.fn().mockResolvedValue([]));
  await using _screen = await render(
    <Harness onCopied={copied} profile={{ ...main, expectedGoogle: ["work@example.org"] }} />,
  );
  await page.getByRole("button", { name: "Start" }).click();
  await finish(f, {
    outcome: "copied",
    browser: "Edge",
    sites: ["google.com", "overleaf.com"],
    main: {
      units: [
        { sites: ["google.com"], outcome: "copied" },
        { sites: ["overleaf.com"], outcome: "conflict" },
      ],
      unsupported: 0,
    },
    google: "accepted",
  });
  await vi.waitFor(() => expect(copied).toHaveBeenCalledOnce());
  expect(state.toast).toHaveBeenCalledWith(
    expect.objectContaining({ title: expect.stringContaining("overleaf.com") }),
  );
  expect(state.toast).toHaveBeenCalledWith(
    expect.objectContaining({ description: "work@example.org" }),
  );
});
