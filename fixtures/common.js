// Every page keeps its own list of what reached it, which the driver reads apart from the agent.
window.log = [];
window.note = (what) => {
  window.log.push({ t: Math.round(performance.now()), what });
  const box = document.querySelector("#log");
  if (box) box.textContent = window.log.map((e) => e.what).slice(-14).join("\n");
};
