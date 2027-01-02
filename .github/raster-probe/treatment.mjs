// Run outside the timed interval, on the same seeded page as the baseline.
export async function applyTreatment(page, variant, trace) {
  return page.evaluate(
    async ({ variant, trace }) => {
      const trial = {
        upstreamall:"", extra:"",deep:"",all:"",buttons:"",prose:"",both:"",reference: "",
        upstream: "body, .surface-grain {background-image:none!important}",
        body: "body {background-image:none!important}",
        card: '[data-slot="sidebar-inset"] {background-image:none!important}',
        sidebar: '[data-slot="sidebar"] .surface-grain, [data-slot="sidebar"].surface-grain {background-image:none!important}',
        tile: "",
        tilecard: "",
        normal: "",
        wide: "",
        narrow: "",
        bare: ".messages-timeline-scroll {mask-image:none!important}",
        nomask: ".messages-timeline-scroll {mask-image:none!important}",
        canvas: "[data-chat-canvas] {will-change:transform!important}",
        inset: '[data-slot="sidebar-inset"] {will-change:transform!important}',
        grain: "body, .surface-grain {background-image:none!important}",
        contain: "[data-chat-canvas] {contain:paint!important}",
      };
      if (!Object.hasOwn(trial, variant)) throw Error("Unknown variant");
      if (!window.__trialSheet) {
        const sheet = new CSSStyleSheet();
        if (variant === "tile" || variant === "tilecard") {
          const style=getComputedStyle(document.body);
          const side=parseFloat(style.backgroundSize);
          const source=style.backgroundImage;
          if (!source.startsWith('url("data:image/svg+xml,') || !(side>0)) throw Error("Missing grain source");
          const image=new Image();
          image.src=source.slice(5,-2);
          await image.decode();
          const canvas=document.createElement('canvas');
          canvas.width=canvas.height=Math.round(side*devicePixelRatio);
          const context=canvas.getContext('2d');
          context.drawImage(image,0,0,canvas.width,canvas.height);
          const data=context.getImageData(0,0,canvas.width,canvas.height).data;
          if(!data.some((x,i)=>i%4===3 && x>0)) throw Error("Transparent texture");
          const target=variant==="tile"?"body, .surface-grain":'[data-slot="sidebar-inset"]';
          trial[variant]=target+' {background-image:url("'+canvas.toDataURL()+'")!important}';
        }
        sheet.replaceSync(trial[variant]);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        window.__trialSheet = sheet;
      }
      const hideScrollbars = (() => {
        const el = document.createElement("div");
        el.style.cssText =
          "position:fixed;top:-100px;left:-100px;overflow:scroll;width:50px;height:50px;scrollbar-gutter:auto;visibility:hidden;border:none";
        document.body.appendChild(el);
        const hidden = el.offsetWidth === el.clientWidth;
        el.remove();
        return hidden;
      })();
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
      const list = document.querySelector(".messages-timeline-scroll");
      const style = getComputedStyle(list);
      const isPromoted = (sel) =>
        [...document.querySelectorAll(sel)].filter(
          (el) => getComputedStyle(el).willChange === "transform",
        ).length;
      const counts = {
        variant,
        distance:window.__distance??250,
        buttons:document.querySelectorAll('[data-assistant-actions] button').length,
        prose:document.querySelectorAll('[data-message-role="assistant"] .scient-reply-prose').length,
        hideScrollbars,
        width: innerWidth,
        containment: getComputedStyle(list.closest("[data-chat-canvas]")).contain,
        promotedInset: isPromoted('[data-slot="sidebar-inset"]'),
        sidebarTextures: [...document.querySelectorAll('[data-slot="sidebar"] .surface-grain, [data-slot="sidebar"].surface-grain')].filter(el=>getComputedStyle(el).backgroundImage!=="none").length,
        bodyTile:getComputedStyle(document.body).backgroundImage.includes('data:image/png'),
        insetTile:getComputedStyle(list.closest('[data-slot="sidebar-inset"]')).backgroundImage.includes('data:image/png'),
        bodyTexture: getComputedStyle(document.body).backgroundImage !== "none",
        insetTexture: getComputedStyle(list.closest('[data-slot="sidebar-inset"]')).backgroundImage !== "none",
        fadeClass: list.classList.contains("topbar-scroll-fade"),
        masked: style.maskImage !== "none",
        gutter: list.offsetWidth - list.clientWidth,
        listWidth: list.clientWidth,
        listHeight: list.clientHeight,
        scrollStyle: style.scrollbarWidth,
        background: style.backgroundColor,
        promotedList: isPromoted(".messages-timeline-scroll"),
        promotedCanvas: isPromoted("[data-chat-canvas]"),
        promotedComposer: isPromoted('[data-slot="composer-shell"]'),
        promotedStrips: isPromoted("[data-minimap-strip]"),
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
