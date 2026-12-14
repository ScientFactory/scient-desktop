import "../../index.css";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ProfilePicture } from "./ProfilePicture";

it("keeps Main legible at both profile sizes in each theme", async () => {
  await page.viewport(400, 96);
  await using _screen = await render(
    <div className="flex">
      {["light", "dark"].map((theme) => (
        <div
          key={theme}
          data-theme-test={theme}
          className={theme}
          style={{
            display: "flex",
            width: 200,
            height: 96,
            alignItems: "center",
            justifyContent: "center",
            gap: 16,
            background: theme === "dark" ? "#111" : "#fafafa",
            color: theme === "dark" ? "#eee" : "#191919",
          }}
        >
          <ProfilePicture id={DEFAULT_BROWSER_PROFILE_ID} name="Main" size="sm" />
          <div style={{ width: 40 }}>Main</div>
          <ProfilePicture id={DEFAULT_BROWSER_PROFILE_ID} name="Main" />
        </div>
      ))}
    </div>,
    { router: false },
  );
  for (const theme of ["light", "dark"]) {
    const frames = document.querySelectorAll(`[data-theme-test="${theme}"] > span`);
    expect(frames).toHaveLength(2);
    for (const [i, frame] of frames.entries()) {
      const mark = frame.firstElementChild!;
      expect(frame.getBoundingClientRect().width).toBe(i ? 40 : 20);
      expect(mark.getBoundingClientRect().width).toBe(i ? 24 : 12);
      expect(getComputedStyle(mark).maskImage).toContain(
        i ? "scient-symbol.svg" : "scient-symbol-strong.svg",
      );
      expect(getComputedStyle(mark).backgroundColor).toBe(
        theme === "light" ? "rgb(56, 56, 56)" : "rgb(228, 228, 228)",
      );
      expect(getComputedStyle(frame).backgroundColor).toBe(
        theme === "light" ? "rgb(234, 234, 234)" : "rgb(51, 51, 51)",
      );
    }
  }
  const dir = import.meta.env.VITE_AVATAR_DIR;
  if (dir)
    await page.screenshot({
      path: dir + "/main-" + window.devicePixelRatio + ".png",
      scale: "device",
    });
});
