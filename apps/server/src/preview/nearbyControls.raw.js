// What a person could use on the page now: the controls of an open modal dialog, else the page's.
(() => {
  const fields =
    'input:not([type="hidden"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  const controls = `${fields}, a[href], button, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"]`;
  const dialog = [...document.querySelectorAll("dialog:modal")].at(-1);
  const found = new Set();
  for (const element of (dialog ?? document).querySelectorAll(controls)) {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    if (element.matches(":disabled") || element.closest("[inert], [aria-hidden='true']")) continue;
    // A field's own text may be private, so only its label names it.
    const isField = element.matches(fields);
    const name =
      element.getAttribute("aria-label") ||
      (isField ? element.labels?.[0]?.innerText || element.placeholder : element.innerText) ||
      element.id;
    if (!name) continue;
    const role =
      element.getAttribute("role") ??
      { A: "link", INPUT: "field", TEXTAREA: "field" }[element.tagName] ??
      element.localName;
    found.add(`${role} "${name.replace(/\s+/g, " ").trim().slice(0, 60)}"`);
  }
  return {
    loaded: document.readyState === "complete",
    dialog: dialog !== undefined,
    controls: [...found].slice(0, 200),
  };
})();
