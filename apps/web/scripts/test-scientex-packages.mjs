// Run after building all three packages. Resolution starts outside the workspace.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { chromium } from "playwright";

const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scientex-test-"));
const installed = NodePath.join(temp, "node_modules", "@scientfactory");
async function install(name) {
  const dest = NodePath.join(installed, name);
  NodeFS.cpSync(new URL("../../../packages/" + name + "/dist/", import.meta.url), dest, {
    recursive: true,
  });
  const pkg = JSON.parse(NodeFS.readFileSync(NodePath.join(dest, "package.json"), "utf8"));
  NodeAssert.equal(pkg.name, "@scientfactory/" + name);
  NodeAssert.deepEqual(
    Object.keys(pkg.dependencies ?? {}),
    name === "scientex-integration" ? ["@scientfactory/scientex"] : [],
  );
  for (const file of ["index.js", "index.d.ts"]) {
    const text = NodeFS.readFileSync(NodePath.join(dest, file), "utf8");
    if (name !== "scientex-integration")
      NodeAssert.doesNotMatch(text, /^(?:import |export .* from ["'])/mu);
  }
  return import(NodeURL.pathToFileURL(NodePath.join(dest, pkg.exports["."].import)).href);
}

try {
  const {
    createScientexSession,
    compileScientex,
    applyScientexChange,
    createLatexEditorSourceSnapshot,
  } = await install("scientex");
  const line = "One $\\frac{a}{b}$.";
  const source = line + "\r\n\r\n" + line;
  const doc = createScientexSession(source);
  const { paper } = doc;
  NodeAssert.ok(doc.eligible);
  const point = { block: 1, field: 2, caret: 2 };
  const version = paper.revision;
  NodeAssert.ok(paper.replace(version, point, "bb"));
  NodeAssert.equal(doc.source(), line + "\r\n\r\nOne $\\frac{a}{bb}$.");
  NodeAssert.ok(!paper.replace(version, point, "cc"));
  NodeAssert.deepEqual(paper.block(1), createScientexSession(doc.source()).paper.block(1));
  NodeAssert.ok(paper.history(false));
  NodeAssert.equal(doc.source(), source);
  NodeAssert.ok(paper.history(true));
  NodeAssert.equal(paper.block(1).fields[2].text, "bb");
  const table = createScientexSession("\\begin{tabular}{ll}A & B \\\\ C & D\\end{tabular}");
  NodeAssert.ok(table.eligible);
  NodeAssert.ok(table.paper.replace(table.paper.revision, { block: 0, field: 3, caret: 1 }, "E"));
  NodeAssert.equal(table.source(), "\\begin{tabular}{ll}A & B \\\\ C & E\\end{tabular}");
  const locked = createScientexSession("\\unknown{qq}");
  NodeAssert.equal(locked.eligible, false);
  NodeAssert.equal(locked.source(), "\\unknown{qq}");
  const projection = compileScientex("Hello");
  const content = structuredClone(projection.content);
  content.content[0].content[0].text = "Hello!";
  NodeAssert.equal(applyScientexChange("Hello", projection, content).source, "Hello!");

  const { bindScientex, commitScientexEdit } = await install("scientex-integration");
  const snapshot = createLatexEditorSourceSnapshot("Hello");
  const next = createLatexEditorSourceSnapshot("Hello!");
  const calls = [];
  const host = {
    onEdit: () => ({
      accepted: true,
      snapshot: next,
      inverseEdit: { source: next.source, patches: [] },
    }),
    sourceSession: { visualEdited: () => calls.push("history") },
    onDocumentChange: ({ revision }) => calls.push(revision),
  };
  const request = { snapshot, edit: { source: snapshot.source, patches: [] } };
  const commit = (settings) =>
    commitScientexEdit(
      settings,
      request,
      () => calls.push("draft"),
      () => "changed",
    );
  NodeAssert.ok(!commit({ ...host, disabled: true }).accepted);
  NodeAssert.ok(!commit({ ...host, projectIncomplete: true }).accepted);
  NodeAssert.ok(
    !commit({ ...host, onEdit: () => ({ accepted: false, reason: "stale" }) }).accepted,
  );
  NodeAssert.deepEqual(calls, []);
  NodeAssert.ok(commit(host).accepted);
  await Promise.resolve();
  NodeAssert.deepEqual(calls, ["draft", "history", "changed"]);
  NodeAssert.ok(
    commit({ ...host, projectRecovery: { checkpoint: (receipt) => calls.push(receipt) } }).accepted,
  );
  await Promise.resolve();
  NodeAssert.deepEqual(calls.slice(3), [next, "history", "changed"]);
  const stale = bindScientex(() => NodeAssert.fail("mapped stale project"))(projection, snapshot, {
    read: () => ({ editorSnapshot: next }),
    write: () => NodeAssert.fail("wrote stale project"),
    reveal: () => {},
  });
  NodeAssert.equal(
    stale.paper.replace(stale.paper.revision, { block: 0, field: 0, caret: 6 }, "Hello!"),
    false,
  );

  await install("ink");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent('<div id="paper" style="width:800px;height:420px"></div>');
    const bundles = ["scientex", "ink"].map((name) =>
      NodeFS.readFileSync(NodePath.join(installed, name, "index.js"), "utf8"),
    );
    await page.evaluate(async (code) => {
      const load = (text) =>
        import(URL.createObjectURL(new Blob([text], { type: "text/javascript" })));
      const { createScientexSession } = await load(code[0]);
      const { mountInk } = await load(code[1]);
      window.doc = createScientexSession("Hello");
      window.view = mountInk(document.querySelector("#paper"), window.doc.paper, {
        writing: "Writing",
        formula: "Math",
        protectedContent: "Open",
        refused: "Refused",
        unstored: "Copy",
        editing() {},
        hold: () => true,
      });
    }, bundles);
    const field = page.locator("textarea");
    await field.focus();
    await field.press("End");
    await page.keyboard.type("!");
    NodeAssert.equal(await page.evaluate(() => window.doc.source()), "Hello!");
    await page.evaluate(() => window.view.unmount());
    NodeAssert.equal(await field.count(), 0);
    NodeAssert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
  console.log("Standalone Scientex, integration and Ink passed in Node and Chromium.");
} finally {
  NodeFS.rmSync(temp, { recursive: true, force: true });
}
