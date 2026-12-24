import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { defaultAccountControls } from "@t3tools/contracts/scient/accounts";
import { render } from "../../../test/render";
import { ProfileSwitcher } from "./ProfileSwitcher";

const state = vi.hoisted(() => ({
  accounts: [] as ReadonlyArray<unknown>,
  profileChoices: undefined as unknown,
  profiles: [] as ReadonlyArray<{ id: string; name: string }>,
  choose: vi.fn(),
}));
vi.mock("./useAccounts", () => ({
  useAccounts: () => ({
    data: { accounts: state.accounts, profiles: [], profileChoices: state.profileChoices },
    canWrite: true,
  }),
  useAccountCommand: () => state.choose,
}));
// The desktop, where another browser's profiles can be read.
vi.mock("~/components/preview/previewBridge", () => ({ previewBridge: {} }));
vi.mock("~/hooks/useSettings", async (original) => ({
  ...(await original<object>()),
  useClientSettings: (select: (settings: object) => unknown) =>
    select({ browserProfiles: state.profiles, browserDefaultProfileId: "default" }),
}));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<object>()),
  useQuietThreadShell: () => undefined,
}));

const threadRef = {
  environmentId: EnvironmentId.make("environment-fixture"),
  threadId: ThreadId.make("thread-fixture"),
};
const signedInOnWork = {
  details: { kind: "website", profileId: "work", sites: ["example.com"] },
  secrets: {},
  controls: defaultAccountControls("website"),
};

function reset() {
  state.accounts = [];
  state.profileChoices = undefined;
  state.profiles = [];
  state.choose.mockReset();
}

const switcher = (activeProfileId: string, onOpenInProfile = vi.fn()) => (
  <ProfileSwitcher
    threadRef={threadRef}
    url="https://www.example.com/inbox"
    activeProfileId={activeProfileId}
    onOpenInProfile={onOpenInProfile}
  />
);

it("names the profiles signed in to the page in the menu, and adds nothing to the toolbar", async () => {
  reset();
  state.accounts = [signedInOnWork];
  state.profiles = [
    { id: "home", name: "Home" },
    { id: "work", name: "Work" },
  ];
  const onOpenInProfile = vi.fn();
  await using screen = await render(switcher("home", onOpenInProfile));
  expect(screen.container.textContent).not.toContain("Signed in");
  await page.getByRole("button", { name: "Profile: Home" }).click();
  await page.getByRole("menuitem", { name: /Work/ }).click();
  expect(onOpenInProfile).toHaveBeenCalledWith("work");
  expect(state.choose).toHaveBeenCalledWith(expect.objectContaining({ profileId: "work" }));
});

it("shows Main alone and opens an incognito tab without remembering it", async () => {
  reset();
  const onOpenInProfile = vi.fn();
  await using _screen = await render(switcher("default", onOpenInProfile));
  await page.getByRole("button", { name: "Profile: Main" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Main" })).toBeVisible();
  await page.getByRole("menuitem", { name: "New incognito tab" }).click();
  expect(onOpenInProfile).toHaveBeenCalledExactlyOnceWith("incognito");
  expect(state.choose).not.toHaveBeenCalled();
});
