// Run outside the timed interval, on the same seeded page as the baseline.
export async function applyTreatment(page, variant, trace) {
  return page.evaluate(
    ({ variant, trace }) => {
      const stop = (selector) =>
        `:is(${selector}), :is(${selector})::before, :is(${selector})::after {transition:none!important}`;
      const trial = {
        reference: "",
        normal: "",
        sidebar: '[data-slot="sidebar"],[data-slot="sidebar"] * {visibility:hidden!important}',
        animation:
          "*,*::before,*::after {animation-play-state:paused!important;transition:none!important}",
        keyframes: "*,*::before,*::after {animation-play-state:paused!important}",
        transitions: stop("*"),
        upstream: stop("*"),
        timeline: stop(".messages-timeline-scroll, .messages-timeline-scroll *"),
        outside: stop("*:not(.messages-timeline-scroll, .messages-timeline-scroll *)"),
        minimap: stop("[data-minimap-strip]"),
        answer: stop('[data-message-role="assistant"], [data-message-role="assistant"] *'),
      };
      if (!Object.hasOwn(trial, variant)) throw Error("Unknown variant");
      if (!window.__trialSheet) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(trial[variant]);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        window.__trialSheet = sheet;
      }
      const answer = document.querySelector('[data-message-role="assistant"]');
      if (trace) {
        const counts = Object.create(null);
        const record = (e) => {
          const el = e.target;
          if (!(el instanceof Element)) return;
          const scope = el.closest("[data-minimap-strip]")
            ? "minimap"
            : el.closest('[data-slot="scroll-area-scrollbar"]')
              ? "scrollbar"
              : el.closest(".chat-markdown[data-streaming]")
                ? "stream"
                : el.closest(".chat-markdown")
                  ? "markdown"
                  : el.closest('[data-message-role="assistant"]')
                    ? "answer"
                    : el.closest(".messages-timeline-scroll")
                      ? "timeline"
                      : el.closest('[data-slot="sidebar"]')
                        ? "sidebar"
                        : el.closest('[data-slot="composer-shell"]')
                          ? "composer"
                          : "outside";
          const prop = e.propertyName ?? e.animationName;
          const key = [
            scope,
            el.tagName,
            el
              .closest("[data-slot]")
              ?.getAttribute("data-slot")
              ?.match(/^[a-z-]{1,50}$/)?.[0] ?? "-",
            e.pseudoElement || "-",
            e.type,
            /^[a-zA-Z-]{1,64}$/.test(prop) ? prop : "other",
          ].join("/");
          counts[key] = (counts[key] ?? 0) + 1;
        };
        const events = ["transitionrun", "transitioncancel", "animationstart"];
        events.forEach((name) => document.addEventListener(name, record, true));
        window.__motionCapture = (start) => {
          if (start) {
            for (const k in counts) delete counts[k];
            return;
          }
          events.forEach((name) => document.removeEventListener(name, record, true));
          return counts;
        };
      }
      const sidebar = document.querySelector('[data-slot="sidebar"]');
      const cells = [...document.querySelectorAll(".chat-markdown table :is(th,td)")];
      const counts = {
        variant,
        strips: document.querySelectorAll("[data-minimap-strip]").length,
        transition: getComputedStyle(document.body).transitionProperty,
        play: getComputedStyle(document.body).animationPlayState,
        answerTransition: answer && getComputedStyle(answer).transitionProperty,
        backdrops: trace
          ? [...document.querySelectorAll("*")].filter((el) =>
              [null, "::before", "::after"].some((pseudo) => {
                const style = getComputedStyle(el, pseudo);
                return (
                  (!pseudo || style.content !== "none") &&
                  !!style.backdropFilter &&
                  style.backdropFilter !== "none"
                );
              }),
            ).length
          : null,
        cells: cells.length,
        decorated: cells.filter((el) => getComputedStyle(el).backgroundImage !== "none").length,
        answer: answer ? getComputedStyle(answer).visibility : null,
        pointer: answer ? getComputedStyle(answer).pointerEvents : null,
        sidebar: sidebar ? getComputedStyle(sidebar).visibility : null,
        animations: document.getAnimations().filter((a) => a.playState === "running").length,
        paused: document.getAnimations().filter((a) => a.playState === "paused").length,
      };
      return counts;
    },
    { variant, trace },
  );
}

// Restore navigation after the timed rounds. The trace applies its own fresh treatment.
export async function restoreNavigation(page) {
  await page.evaluate(() => {
    const sheet = window.__trialSheet;
    if (!sheet) throw Error("No probe stylesheet to restore");
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    delete window.__trialSheet;
    const sidebar = document.querySelector('[data-slot="sidebar"]');
    if (!sidebar || getComputedStyle(sidebar).visibility !== "visible")
      throw Error("Sidebar still hidden before hub navigation");
  });
}

// Layer IDs allow raster tasks to be joined to the elements that own them.
// Never save text, URLs, full attribute values, screenshots or the raw trace.
export async function inspectLayers(page) {
  const cdp = await page.context().newCDPSession(page);
  const layers = new Map(),
    paints = new Map();
  cdp.on("LayerTree.layerTreeDidChange", ({ layers: all }) => {
    for (const layer of all ?? []) layers.set(layer.layerId, layer);
  });
  cdp.on("LayerTree.layerPainted", ({ layerId }) =>
    paints.set(layerId, (paints.get(layerId) ?? 0) + 1),
  );
  await cdp.send("DOM.enable");
  await cdp.send("LayerTree.enable");
  return async () => {
    await cdp.send("LayerTree.disable");
    const summary = [];
    for (const layer of layers.values()) {
      if (!layer.drawsContent) continue;
      const { layerId, backendNodeId, width, height } = layer;
      let info = {};
      if (backendNodeId) {
        const obj = await cdp.send("DOM.resolveNode", { backendNodeId }).catch(() => null);
        if (obj?.object?.objectId) {
          const r = await cdp
            .send("Runtime.callFunctionOn", {
              objectId: obj.object.objectId,
              functionDeclaration: `function(){
              const el=this.nodeType===1?this:this.parentElement;
              if(!el?.closest) return {};
              const scope=el.closest('[data-slot="sidebar"]')?"sidebar":
                el.closest('[data-slot="composer-shell"]')?"composer":
                el.closest('[data-message-role="assistant"]')?"answer":
                el.closest('.messages-timeline-scroll')?"scroll":
                el.closest('[data-chat-canvas]')?"chat":"other";
              return {scope,tag:el.tagName,slot:el.closest('[data-slot]')?.getAttribute('data-slot')?.match(/^[a-z-]{1,50}$/)?.[0]??null};
            }`,
              returnByValue: true,
            })
            .catch(() => null);
          info = r?.result?.value ?? {};
        }
      }
      summary.push({ layerId, width, height, paints: paints.get(layerId) ?? 0, ...info });
    }
    await cdp.detach();
    return summary;
  };
}
