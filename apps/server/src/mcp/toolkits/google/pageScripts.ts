/**
 * Runs in a Google editor tab. No innerHTML or DOMParser (Trusted Types) and no system clipboard:
 * pastes and copies are script-made events with their own DataTransfer. A Menus-search row runs
 * on a script-made click; a script-made Enter there is ignored. Returns `{ ok }` or `{ error }`.
 */
const PAGE_RUNTIME = String.raw`async (op, args, deadline) => {
  // Evaluation can outlive its caller. A timer alone cannot protect a suspended tab.
  const checkTime = () => {
    if (Date.now() >= deadline) throw new Error("Google editor deadline reached. The outcome is unknown. Do not retry before checking the file.");
  };
  const wait = async (ms) => {
    checkTime();
    await new Promise((resolve) => setTimeout(resolve, ms));
    checkTime();
  };
  const until = async (test, ms, step) => {
    const end = Date.now() + (ms || 3000);
    for (;;) {
      const value = test();
      if (value || Date.now() > end) return value;
      await wait(step || 25);
    }
  };
  const shown = (element) => {
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return !!element;
  };
  const click = (element) => {
    checkTime();
    for (const type of ["mouseover", "mousedown", "mouseup", "click"])
      element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0 }));
  };
  const keys = (element, init) => {
    checkTime();
    for (const type of ["keydown", "keyup"])
      element.dispatchEvent(new KeyboardEvent(type, Object.assign({ bubbles: true, cancelable: true }, init)));
  };
  const fail = (message) => { throw new Error(message); };
  const label = (row) => (row.textContent || "").replace(/\s+/g, " ").trim();
  const menuRows = () => [...document.querySelectorAll(".ac-renderer .ac-row")];
  const rowName = (row) => {
    const content = row.querySelector(".docs-omnibox-row-content") || row;
    return label(content);
  };
  const menu = async (name) => {
    checkTime();
    const box = document.querySelector(".docs-omnibox-input");
    if (!box) fail("This editor has no Menus search box in its toolbar.");
    box.focus();
    box.value = name;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    keys(box, { key: "a", code: "KeyA", keyCode: 65 });
    const wanted = name.replace(/\s+/g, " ").trim().toLowerCase();
    const row = await until(() => menuRows().find((candidate) => rowName(candidate).toLowerCase() === wanted), 2000);
    const options = menuRows().map(rowName).filter((text) => text && text !== "Find in document");
    if (!row) {
      keys(box, { key: "Escape", code: "Escape", keyCode: 27 });
      return { ran: false, options: [...new Set(options)].slice(0, 12) };
    }
    click(row);
    await wait(60);
    return { ran: true };
  };
  const runMenu = async (name) => {
    const result = await menu(name);
    if (!result.ran) fail("No menu command named \"" + name + "\". Close matches: " + result.options.join("; "));
  };

  // Sheets
  const grid = () => document.querySelector("#waffle-rich-text-editor") || fail("This tab is not a Google Sheets editor.");
  const activeTab = () => label(document.querySelector(".docs-sheet-active-tab .docs-sheet-tab-name") || document.body).slice(0, 200);
  const quote = (sheet) => "'" + sheet.replace(/'/g, "''") + "'";
  const bare = (ref) => ref.slice(ref.lastIndexOf("!") + 1).replace(/\$/g, "").toUpperCase();
  const select = async (sheet, ref) => {
    checkTime();
    const box = document.querySelector("#t-name-box") || fail("This tab is not a Google Sheets editor.");
    box.focus();
    box.value = sheet ? quote(sheet) + "!" + ref : ref;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    const enter = { key: "Enter", code: "Enter", keyCode: 13, which: 13 };
    box.dispatchEvent(new KeyboardEvent("keydown", Object.assign({ bubbles: true, cancelable: true }, enter)));
    box.dispatchEvent(new KeyboardEvent("keypress", Object.assign({ bubbles: true, cancelable: true }, enter)));
    box.dispatchEvent(new KeyboardEvent("keyup", Object.assign({ bubbles: true, cancelable: true }, enter)));
    if (sheet && activeTab() !== sheet) await until(() => activeTab() === sheet, 3000);
    if (sheet && activeTab() !== sheet) fail("Could not open tab " + sheet + ".");
    const got = bare(box.value);
    // A filter-hidden row moves the selection to the next shown row, so check where it landed.
    if (got !== bare(ref)) fail("Selecting " + ref + " selected " + got + " instead; a filter may hide that row.");
    return got;
  };
  const transfer = (type, html, text) => {
    checkTime();
    const data = new DataTransfer();
    if (html) data.setData("text/html", html);
    if (text !== undefined) data.setData("text/plain", text);
    grid().dispatchEvent(new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }));
    return data;
  };
  const sheetsCopy = () => transfer("copy");
  const copiedText = async (sheet, ref) => {
    await select(sheet, ref);
    return sheetsCopy().getData("text/plain") || "";
  };
  // What each write pasted into its scratch area, as copied back right after the paste. Only
  // cells that still read exactly that are ever cleared, so data moved there is never deleted.
  const scratchRecords = () =>
    window[Symbol.for("scient.google.scratch")] || (window[Symbol.for("scient.google.scratch")] = new Map());

  // Docs
  const docTarget = () => {
    const frame = document.querySelector(".docs-texteventtarget-iframe") || fail("This tab is not a Google Docs editor.");
    return frame.contentDocument.querySelector("[contenteditable=true]") || frame.contentDocument.body;
  };
  const findDialog = async () => {
    const usable = (dialog) => dialog && shown(dialog) && dialog.querySelector("input[aria-label=Find]");
    let dialog = document.querySelector(".appsDocsUiWizFindandreplacedialogContainer");
    if (!usable(dialog)) {
      await runMenu("Find and replace");
      dialog = await until(() => {
        const found = document.querySelector(".appsDocsUiWizFindandreplacedialogContainer");
        return usable(found) ? found : null;
      }, 3000);
    }
    return dialog || fail("The Find and replace dialog did not open.");
  };
  const setInput = (input, value) => {
    checkTime();
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const button = (root, text) => [...root.querySelectorAll("button, [role=button]")].find((element) => label(element) === text);
  const matchStatus = (dialog) => {
    const match = /(\d+) of (\d+)/.exec(dialog.textContent || "");
    return match ? { current: Number(match[1]), count: Number(match[2]) } : { current: 0, count: 0 };
  };
  const findIn = async (text, occurrence, expectedCount, all) => {
    const dialog = await findDialog();
    const matchCase = [...dialog.querySelectorAll("input[type=checkbox]")].find((box) => {
      const holder = box.closest("label") || box.parentElement.parentElement;
      return holder && /Match case/.test(holder.textContent || "");
    });
    if (matchCase && !matchCase.checked) click(matchCase);
    setInput(dialog.querySelector("input[aria-label=Find]"), text);
    // Docs updates the counter asynchronously and can initially show the prior search.
    await wait(200);
    await until(() => matchStatus(dialog).current > 0, 1500);
    const status = matchStatus(dialog);
    if (expectedCount !== undefined && status.count !== expectedCount) {
      await closeDialog(dialog);
      fail("The editor found " + status.count + " matches but the export had " + expectedCount + ". Check pending suggestions and case. Nothing was replaced.");
    }
    const wanted = occurrence || 1;
    if (all || wanted > status.count || status.current === 0) return { dialog, count: status.count };
    const move = async (direction, expected) => {
      const control = button(dialog, direction);
      if (control) click(control);
      await wait(80);
      const selected = control && await until(() => {
        const live = matchStatus(dialog);
        return live.count === status.count && live.current === expected;
      }, 900);
      if (!selected) {
        const current = matchStatus(dialog).current;
        await closeDialog(dialog);
        fail("Docs showed match " + current + " after " + direction + " instead of " + expected + ". No edit was sent.");
      }
    };
    // "1 of 1" can describe a highlight while the caret is still in the previous
    // paragraph. Explicitly select the match, even when its number already shows.
    let current = status.current;
    if (current === wanted) {
      await move("Next", current % status.count + 1);
      if (status.count > 1) await move("Previous", wanted);
    } else {
      const forward = (wanted - current + status.count) % status.count;
      const next = forward <= status.count - forward;
      for (let step = 0; step < Math.min(forward, status.count - forward); step++) {
        current = next ? current % status.count + 1 : current === 1 ? status.count : current - 1;
        await move(next ? "Next" : "Previous", current);
      }
    }
    return { dialog, count: status.count, current: matchStatus(dialog).current };
  };
  const closeDialog = async (dialog) => {
    const close = dialog.querySelector("button[aria-label=Close]");
    if (close) click(close);
    await wait(150);
  };
  const mode = () => label(document.querySelector("#docs-toolbar-mode-switcher") || document.createElement("i"));
  const insertText = async (box, text) => {
    checkTime();
    box.focus();
    if (document.activeElement !== box) fail("The comment box did not take focus.");
    const selection = getSelection();
    selection.selectAllChildren(box);
    selection.collapseToEnd();
    if (!document.execCommand("insertText", false, text)) fail("Typing into the comment box failed.");
    await wait(120);
  };

  const ops = {
    info: async () => ({
      url: location.href,
      title: document.title,
      // Whether this is an editor at all, and if not, what Google shows instead.
      editor: !!document.querySelector(".docs-omnibox-input, #t-name-box, .docs-texteventtarget-iframe, #docs-editor"),
      page: (document.body ? document.body.innerText : "").replace(/\s+/g, " ").trim().slice(0, 400),
      sheet: document.querySelector("#t-name-box") ? { active: activeTab(), selection: document.querySelector("#t-name-box").value } : undefined,
      docMode: document.querySelector(".docs-texteventtarget-iframe") ? mode() : undefined,
    }),
    download: async ({ path, chunk }) => {
      const response = await fetch(path);
      const type = response.headers.get("content-type") || "";
      if (response.status === 401 || response.status === 403)
        fail("Google refused the export (" + response.status + "): the account signed in to this tab has no access to the file, or its owner turned off downloads. Open the file in a profile or account that has access.");
      if (!response.ok || /text\/html/.test(type))
        fail("The export answered " + response.status + " " + type + "; the file may need another account or not allow downloads.");
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = "";
      for (let index = 0; index < bytes.length; index += 0x8000)
        binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
      const encoded = btoa(binary);
      if (encoded.length <= chunk) return { bytes: bytes.length, data: encoded };
      const store = window[Symbol.for("scient.google.download")] || (window[Symbol.for("scient.google.download")] = new Map());
      const id = Math.random().toString(36).slice(2);
      store.set(id, encoded);
      return { bytes: bytes.length, id, chunks: Math.ceil(encoded.length / chunk) };
    },
    downloadChunk: async ({ id, index, chunk }) => {
      const store = window[Symbol.for("scient.google.download")];
      const encoded = store && store.get(id);
      if (encoded === undefined) fail("The download is no longer in the page.");
      const part = encoded.slice(index * chunk, (index + 1) * chunk);
      if ((index + 1) * chunk >= encoded.length) store.delete(id);
      return part;
    },
    menu: async ({ name, sheet, range }) => {
      if (range) await select(sheet, range);
      return menu(name);
    },
    sheetWrite: async ({ sheet, blocks, scratchId }) => {
      grid();
      const started = performance.now();
      const records = scratchRecords();
      if (scratchId && !records.has(scratchId)) records.set(scratchId, []);
      const pasted = scratchId ? records.get(scratchId) : undefined;
      let done = 0;
      for (const block of blocks) {
        // Right before each paste, the keys and headers it relies on must still read as planned.
        for (const check of block.checks || []) {
          const text = (await copiedText(sheet, check.range)).split(check.across ? "\t" : "\n").map((part) => part.trim());
          const wanted = check.expect.map((part) => part.trim());
          while (text.length < wanted.length) text.push("");
          if (text.slice(0, wanted.length).join("\u0000") !== wanted.join("\u0000"))
            fail("Changed before pasting: " + check.range + " reads " + JSON.stringify(text.slice(0, wanted.length)) + ", expected " + JSON.stringify(wanted) + ".");
        }
        if (block.scratch) {
          if (!pasted) fail("A scratch paste needs a scratchId.");
          if ((await copiedText(sheet, block.scratch)).replace(/\s+/g, "") !== "")
            fail("Changed before pasting: the scratch area " + block.scratch + " is not empty any more.");
          const record = { sheet, range: block.scratch, text: null };
          pasted.push(record);
          transfer("paste", block.html, block.text);
          await wait(40);
          record.text = await copiedText(sheet, block.scratch);
          await select(sheet, block.target);
          await runMenu("Paste values only");
        } else {
          // Formulas can't pass through "Paste values only": paste them directly, then put the
          // cells' own formatting back from a copy taken first.
          await select(sheet, block.target);
          sheetsCopy();
          transfer("paste", block.html, block.text);
          await wait(60);
          await select(sheet, block.target);
          await runMenu("Paste format only");
        }
        done++;
      }
      return { done, ms: Math.round(performance.now() - started) };
    },
    scratchClear: async ({ scratchId }) => {
      const records = scratchRecords();
      const pasted = records.get(scratchId);
      if (!pasted) return { known: false, left: [] };
      const left = [];
      for (const record of pasted) {
        try {
          if (record.text === null) {
            left.push(record.range + " (what was pasted there could not be read)");
            continue;
          }
          if ((await copiedText(record.sheet, record.range)) !== record.text) {
            left.push(record.range + " (its contents changed after the paste)");
            continue;
          }
          keys(grid(), { key: "Delete", code: "Delete", keyCode: 46 });
          await wait(40);
          await runMenu("Clear formatting");
        } catch (error) {
          left.push(record.range + " (" + String((error && error.message) || error) + ")");
        }
      }
      records.delete(scratchId);
      return { known: true, left };
    },
    sheetCopyFormat: async ({ sheet, source, target }) => {
      await select(sheet, source);
      sheetsCopy();
      await select(sheet, target);
      await runMenu("Paste format only");
      await runMenu("Paste data validation only");
      return true;
    },
    // The Name box can't reach a hidden column, so writes show it for a moment.
    columnsShow: async ({ sheet, spans }) => {
      for (const span of spans) {
        await select(sheet, span);
        await runMenu("Unhide columns");
      }
      return true;
    },
    columnsHide: async ({ sheet, columns }) => {
      for (const column of columns) {
        await select(sheet, column + ":" + column);
        await runMenu("Hide column");
      }
      return true;
    },
    sheetRestoreView: async ({ sheet, selection }) => {
      await select(sheet, selection);
      return true;
    },
    // Each filtered column's hidden values and condition, with the condition's arguments.
    filterRead: async ({ sheet, row, columns }) => {
      const found = [];
      for (const column of columns) {
        const ref = column + row;
        await select(sheet, ref);
        await runMenu("Open filter dropdown menu");
        const box = await until(() => [...document.querySelectorAll(".waffle-filterbox-container")].find(shown), 3000);
        if (!box) fail("The filter menu of " + ref + " did not open.");
        const condition = label(box.querySelector(".waffle-conditionalformat-condition-type-select .goog-flat-menu-button-caption") || document.createElement("i"));
        const args = [...box.querySelectorAll(".waffle-conditionalformat-arg1, .waffle-conditionalformat-arg2")]
          .filter(shown)
          .map((input) => input.value)
          .filter((value) => value !== "");
        const hidden = [...box.querySelectorAll(".goog-option[aria-label]:not(.goog-submenu)")]
          .filter((option) => option.getAttribute("aria-checked") === "false")
          .map((option) => option.getAttribute("aria-label"));
        click(button(box, "Cancel"));
        await until(() => !shown(box), 1500);
        if (hidden.length > 0 || (condition && condition !== "None"))
          found.push({ column, condition: condition === "None" ? "" : condition, args, hidden });
      }
      return found;
    },
    filterRemove: async ({ sheet, cell }) => {
      await select(sheet, cell);
      await runMenu("Remove filter");
      return true;
    },
    filterCreate: async ({ sheet, range, row, columns }) => {
      await select(sheet, range);
      await runMenu("Create a filter");
      const unrestored = [];
      for (const column of columns) {
        await select(sheet, column.column + row);
        await runMenu("Open filter dropdown menu");
        const box = await until(() => [...document.querySelectorAll(".waffle-filterbox-container")].find(shown), 3000);
        if (!box) fail("The filter menu of " + column.column + row + " did not open.");
        for (const value of column.hidden) {
          const option = [...box.querySelectorAll(".goog-option[aria-label]:not(.goog-submenu)")].find((candidate) => candidate.getAttribute("aria-label") === value);
          if (!option) {
            unrestored.push(column.column + ": " + value + " (no longer a value in the column)");
            continue;
          }
          if (option.getAttribute("aria-checked") === "true") click(option);
          if (option.getAttribute("aria-checked") !== "false") unrestored.push(column.column + ": " + value);
        }
        click(button(box, "OK"));
        await until(() => !shown(box), 1500);
      }
      return { unrestored };
    },

    docMode: async ({ mode: wanted }) => {
      const before = mode();
      if (before !== wanted) await runMenu(wanted + " mode");
      if (mode() !== wanted) await until(() => mode() === wanted, 1500);
      if (mode() !== wanted) fail("The document stayed in " + mode() + " mode.");
      return before;
    },
    docFind: async ({ text, occurrence }) => {
      const found = await findIn(text, occurrence);
      await closeDialog(found.dialog);
      return { count: found.count, current: found.current || 0 };
    },
    docReplace: async ({ text, replacement, occurrence, all, expectedCount }) => {
      const found = await findIn(text, occurrence, expectedCount, all);
      if (found.count === 0 || (!all && found.current !== (occurrence || 1))) {
        await closeDialog(found.dialog);
        return { count: found.count, replaced: 0 };
      }
      setInput(found.dialog.querySelector("input[aria-label='Replace with']"), replacement);
      await wait(100);
      const live = matchStatus(found.dialog);
      if (live.count !== expectedCount || (!all && live.current !== (occurrence || 1))) {
        await closeDialog(found.dialog);
        fail("The selected match changed. Nothing was replaced.");
      }
      click(button(found.dialog, all ? "Replace all" : "Replace"));
      await wait(300);
      await closeDialog(found.dialog);
      return { count: found.count, replaced: all ? found.count : 1 };
    },
    docPaste: async ({ html, text }) => {
      const data = new DataTransfer();
      data.setData("text/html", html);
      data.setData("text/plain", text);
      docTarget().dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      await wait(200);
      return true;
    },
    docComment: async ({ text }) => {
      await runMenu("Add comment");
      const box = await until(() => {
        const active = document.activeElement;
        return active && active.classList && active.classList.contains("docos-input-textarea") ? active : null;
      }, 3000);
      if (!box) fail("The comment box did not open; select text first.");
      await insertText(box, text);
      const view = box.closest(".docos-anchoreddocoview, .docos-docoview") || document;
      const post = [...view.querySelectorAll("[role=button]")].find((element) => label(element) === "Comment" && element.getAttribute("aria-disabled") !== "true");
      if (!post) fail("The Comment button stayed disabled.");
      click(post);
      await wait(600);
      return true;
    },
    docReply: async ({ comment, text }) => {
      const threads = [...document.querySelectorAll(".docos-anchoreddocoview")].filter((thread) => {
        const body = thread.querySelector(".docos-replyview-body");
        return body && (body.textContent || "").includes(comment);
      });
      if (threads.length !== 1) fail(threads.length === 0 ? "No open comment reads \"" + comment + "\"." : threads.length + " comments read \"" + comment + "\"; quote more of it.");
      const thread = threads[0];
      if (thread.closest(".docos-readonly")) fail("The comments are read-only here; close the comment history panel or check edit access.");
      click(thread.querySelector(".docos-replyview-body"));
      const pane = await until(() => {
        const found = thread.querySelector(".docos-docoview-input-pane");
        return found && shown(found) ? found : null;
      }, 3000);
      if (!pane) fail("The reply box did not open.");
      const replies = thread.querySelectorAll(".docos-replyview-body").length;
      await insertText(pane.querySelector(".docos-input-textarea"), text);
      const post = [...pane.querySelectorAll("[role=button]")].find((element) => label(element) === "Reply");
      if (!post || post.getAttribute("aria-disabled") === "true") fail("The Reply button stayed disabled.");
      click(post);
      if (!(await until(() => thread.querySelectorAll(".docos-replyview-body").length > replies, 3000))) fail("The reply did not post.");
      return true;
    },
    nameVersion: async ({ name }) => {
      await runMenu("Name current version");
      const dialog = await until(() => [...document.querySelectorAll("[role=dialog]")].find((candidate) => shown(candidate) && /current version/i.test(candidate.textContent || "") && candidate.querySelector("input")), 3000);
      if (!dialog) fail("The Name current version dialog did not open.");
      const input = dialog.querySelector("input");
      if (/^Rename current version/i.test(label(dialog))) {
        const existing = input.value;
        click(button(dialog, "Cancel"));
        return { existing };
      }
      setInput(input, name);
      await wait(100);
      const save = button(dialog, "Save");
      if (!save || save.disabled) fail("The Save button stayed disabled.");
      click(save);
      if (!(await until(() => !document.contains(dialog) || !shown(dialog), 3000))) fail("The version name was not saved.");
      return { named: name };
    },
  };
  const handler = ops[op];
  if (!handler) return { error: "Unknown page operation " + op };
  try {
    checkTime();
    return { ok: await handler(args || {}) };
  } catch (error) {
    return { error: String((error && error.message) || error) };
  }
}`;

export type PageOperation =
  | "info"
  | "download"
  | "downloadChunk"
  | "menu"
  | "sheetWrite"
  | "scratchClear"
  | "sheetCopyFormat"
  | "sheetRestoreView"
  | "columnsShow"
  | "columnsHide"
  | "filterRead"
  | "filterRemove"
  | "filterCreate"
  | "docMode"
  | "docFind"
  | "docReplace"
  | "docPaste"
  | "docComment"
  | "docReply"
  | "nameVersion";

/** One evaluate expression: the runtime applied to an operation and its JSON arguments. */
export const pageCall = (op: PageOperation, args: unknown, deadline: number) =>
  `(${PAGE_RUNTIME})(${JSON.stringify(op)}, ${JSON.stringify(args ?? {})}, ${JSON.stringify(deadline)})`;

/** Room left in one evaluate expression for arguments. */
export const PAGE_ARGUMENT_BUDGET = 60_000 - PAGE_RUNTIME.length;
