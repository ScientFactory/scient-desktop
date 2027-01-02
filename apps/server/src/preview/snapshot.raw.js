(() => {
  return {
    url: location.href,
    title: document.title,
    loading: document.readyState !== "complete",
    // SCIENT-FORK: An SVG image or other document without HTML has text and no body.
    visibleText:
      document.body?.innerText ||
      document.querySelector(":root:not(html)")?.textContent?.trim() ||
      "",
  };
})();
