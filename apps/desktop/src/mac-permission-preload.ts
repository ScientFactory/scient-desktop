import { ipcRenderer } from "electron";
import { MAC_PERMISSION_HELPER_CHANNEL } from "./ipc/channels.ts";

window.addEventListener("DOMContentLoaded", () => {
  const send = (action: "drag" | "finder" | "close") =>
    ipcRenderer.send(MAC_PERMISSION_HELPER_CHANNEL, action);
  // SCIENT-FORK:START — the demonstration never initiates a native drag.
  const panel = document.getElementById("panel")!;
  const app = document.getElementById("app")!;
  const guide = document.getElementById("guide")!;
  const ghost = document.getElementById("ghost")!;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let motion: Animation | undefined;
  const stop = () => {
    if (!motion) return;
    motion.onfinish = null;
    motion.cancel();
    motion = undefined;
  };
  const demonstrate = (delay: number) => {
    stop();
    if (reduced.matches || guide.hidden) return;
    const play = (delayMs: number) => {
      const distance = ghost.getBoundingClientRect().top - panel.getBoundingClientRect().top;
      return ghost.animate(
        [
          { opacity: 0, transform: "translateY(0) scale(.95)" },
          { opacity: 1, transform: "translateY(0) scale(1.09)", offset: 0.2 },
          { opacity: 1, transform: `translateY(-${distance - 5}px) scale(1.09)`, offset: 0.78 },
          { opacity: 0, transform: `translateY(-${distance + 4}px) scale(.98)` },
        ],
        { duration: 1_650, easing: "ease-in-out", delay: delayMs },
      );
    };
    motion = play(delay);
    motion.onfinish = () => {
      motion = play(550);
    };
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
  });
  reduced.addEventListener("change", stop);
  new ResizeObserver(() => {
    ipcRenderer.send(MAC_PERMISSION_HELPER_CHANNEL, "resize", panel.offsetHeight + 6);
  }).observe(panel);
  document.getElementById("replay")?.addEventListener("click", () => demonstrate(0));
  ipcRenderer.on(MAC_PERMISSION_HELPER_CHANNEL, (_, action: unknown) => {
    if (action === "shown") return demonstrate(850);
    if (action !== "granted") return;
    stop();
    guide.hidden = true;
    document.getElementById("success")!.hidden = false;
  });
  app.addEventListener("pointerdown", stop);
  app.addEventListener("click", stop);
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
