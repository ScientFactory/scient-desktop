// Confirms the test app answers: opens the smoke paper and prints its status. No edits.
import { openApp, openFile, fileStatus, visual } from "../kit.mjs";
const { browser, page, errors } = await openApp();
try { await openFile(page, "latex-smoke", "paper.tex"); console.log("ok", await fileStatus(page), "visual", await visual(page).count(), "errors", errors.filter((e) => !e.includes("WebSocket")).length); }
finally { await browser.close(); }
