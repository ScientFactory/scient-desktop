import { ipcRenderer } from "electron";
import { MAC_PERMISSION_HELPER_CHANNEL } from "./ipc/channels.ts";

window.addEventListener("DOMContentLoaded", () => {
  const send = (action: "drag" | "finder" | "close") =>
    ipcRenderer.send(MAC_PERMISSION_HELPER_CHANNEL, action);
  // SCIENT-FORK:START — the demonstration never initiates a native drag.
  const panel = document.getElementById("panel")!;
  const app = document.getElementById("app")!;
  const missing = document.getElementById("missing")!;
  const quiet = document.getElementById("quiet")!;
  const guide = document.getElementById("guide")!;
  const ghost = document.getElementById("ghost")!;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let motion: Animation | undefined;
  const stop = () => motion?.cancel();
  const demonstrate = () => {
    stop();
    if (reduced.matches) return;
    const distance = ghost.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    motion = ghost.animate(
      [
        { opacity: 0, transform: "translateY(0) scale(.85)" },
        { opacity: 0.95, transform: "translateY(0) scale(1.12)", offset: 0.17 },
        { opacity: 0.95, transform: `translateY(-${distance - 6}px) scale(1.12)`, offset: 0.8 },
        { opacity: 0, transform: `translateY(-${distance}px) scale(.85)` },
      ],
      { duration: 1500, easing: "ease-in-out" },
    );
  };
  reduced.addEventListener("change", stop);
  new ResizeObserver(() => {
    ipcRenderer.send(MAC_PERMISSION_HELPER_CHANNEL, "resize", panel.offsetHeight + 6);
  }).observe(panel);
  missing.addEventListener("click", () => {
    quiet.hidden = true;
    guide.hidden = false;
    app.focus();
    demonstrate();
  });
  document.getElementById("replay")?.addEventListener("click", demonstrate);
  document.getElementById("back")?.addEventListener("click", () => {
    stop();
    guide.hidden = true;
    quiet.hidden = false;
    missing.focus();
  });
  ipcRenderer.on(MAC_PERMISSION_HELPER_CHANNEL, (_, action: unknown) => {
    if (action !== "granted") return;
    stop();
    quiet.hidden = guide.hidden = true;
    document.getElementById("success")!.hidden = false;
  });
  app.addEventListener("pointerdown", stop);
  app.addEventListener("dragstart", (event) => {
    stop();
    // SCIENT-FORK:END
    event.preventDefault();
    send("drag");
  });
  app.addEventListener("click", () => send("finder"));
  document.getElementById("close")?.addEventListener("click", () => send("close"));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") send("close");
  });
});
