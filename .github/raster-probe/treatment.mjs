// Run outside the timed interval, on the same seeded page as the baseline.
export async function applyTreatment(page, variant, trace) {
  return page.evaluate(
    ({ variant, trace }) => {
      const trial = {
        reference: "",
        normal: "",
        answers:
          '[data-message-role="assistant"], [data-message-role="assistant"] * { visibility:hidden!important }',
        sidebar: '[data-slot="sidebar"],[data-slot="sidebar"] * {visibility:hidden!important}',
        animation:
          "*,*::before,*::after {animation-play-state:paused!important;transition:none!important}",
        table: ".chat-markdown table :is(th,td) { background-image:none!important }",
        pointer:
          ".messages-timeline-scroll [data-timeline-row-id], .messages-timeline-scroll [data-timeline-row-id] * {pointer-events:none!important}",
        glass:
          "*,*::before,*::after {backdrop-filter:none!important; -webkit-backdrop-filter:none!important}",
      };
      if (!Object.hasOwn(trial, variant)) throw Error("Unknown variant");
      if (!window.__trialSheet) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(trial[variant]);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        window.__trialSheet = sheet;
      }
      const answer = document.querySelector('[data-message-role="assistant"]');
      const sidebar = document.querySelector('[data-slot="sidebar"]');
      const cells = [...document.querySelectorAll(".chat-markdown table :is(th,td)")];
      const counts = {
        variant,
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
