// What a person could use on the page now: the controls of an open modal dialog, else the page's.
(() => {
  const fields =
    'input:not([type="hidden"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  const controls = `${fields}, a[href], button, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"]`;
  // Opening a dialog focuses it, so of several the focused one is on top.
  const dialog =
    document.activeElement?.closest("dialog:modal") ?? document.querySelector("dialog:modal");
  const visible = (element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const found = new Map();
  for (const element of (dialog ?? document).querySelectorAll(controls)) {
    if (!visible(element)) continue;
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
    const plain = name.replace(/\s+/g, " ").trim();
    found.set(`${role} ${plain}`, { role, name: plain });
  }
  return {
    idle:
      document.readyState === "complete" &&
      ![...document.querySelectorAll('[aria-busy="true"]')].some(visible),
    dialog: dialog !== null,
    controls: [...found.values()].slice(0, 200),
  };
})();
