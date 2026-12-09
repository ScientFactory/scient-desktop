// The microphone test's playback bar fills from its start edge, the side its thumb starts on: the
// left left to right, the right right to left.
import { DirectionProvider } from "@base-ui/react/direction-provider";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { MicrophoneTest } from "./MicrophoneTest";

// A tone from the page itself stands in for the microphone, so no permission is needed.
vi.mock("../../speech/requestMicrophone", () => ({
  requestMicrophone: async () => {
    const context = new AudioContext();
    const tone = context.createOscillator();
    const output = context.createMediaStreamDestination();
    tone.connect(output);
    tone.start();
    return output.stream;
  },
}));

it.each([
  ["ltr", "right"],
  ["rtl", "left"],
] as const)("fills the playback bar from its start edge (%s)", async (dir, fillsTo) => {
  document.documentElement.dir = dir;
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  await using _screen = await render(
    <DirectionProvider direction={dir}>
      <MicrophoneTest microphoneId="" onMicrophoneAccess={() => {}} />
    </DirectionProvider>,
  );
  await page.getByRole("button", { name: "Record", exact: true }).click();
  // A recording of about a second, long enough for the browser to play it back.
  await expect.element(page.getByLabelText("Recording time")).toHaveTextContent("0:01 / 0:10");
  await page.getByRole("button", { name: "Stop recording" }).click();
  const bar = page.getByRole("slider", { name: "Recording playback position" });
  await expect.element(bar).toBeEnabled();

  expect(getComputedStyle(bar.element()).backgroundImage).toMatch(
    new RegExp(`^linear-gradient\\(to ${fillsTo}, `),
  );
});
