import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { openSheet, until } from "../../../test/openSheet";
import { OfficeEditing, type OfficeSend } from "../office/officeAnalytics";
import { SheetAnalytics } from "./sheetAnalytics";

it("measures the real grid: ready with its first cells, and typing, pasting and undo in it", async () => {
  const events: { name: string; properties: Record<string, unknown> }[] = [];
  const send: OfficeSend = (name, properties) => events.push({ name, properties });
  const office = new OfficeEditing(
    "excel",
    EnvironmentId.make("local"),
    "/project",
    "grid.xlsx",
    () => send,
  );
  office.open();
  await using sheet = await openSheet(undefined, new SheetAnalytics(office));
  await until(() => expect(events.map(({ name }) => name)).toContain("office.session.started"));
  sheet.root.focus();
  sheet.shown().select({ row: 1, col: 1 });
  await userEvent.keyboard("12345{Enter}=1+1{Enter}");
  await until(() => expect(sheet.shown().active()).toEqual({ row: 3, col: 1 }));
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "SECRET");
  document.activeElement!.dispatchEvent(
    new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
  );
  // The toolbar is pressed before the workbook has answered. The paste still came from the keyboard.
  const undo = sheet.panel.querySelector('button[aria-label="Undo"]')!;
  undo.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  await userEvent.click(undo);
  // An undo was carried out once it can be redone, and the next edit once it no longer can.
  const redo = sheet.panel.querySelector('button[aria-label="Redo"]')!;
  await until(() => expect(redo.getAttribute("aria-disabled")).not.toBe("true"));
  sheet.root.focus();
  await userEvent.keyboard("{Delete}");
  await until(() => expect(redo.getAttribute("aria-disabled")).toBe("true"));
  office.close();
  const summary = events.find(({ name }) => name === "office.session.ended")!.properties;
  expect(events.find(({ name }) => name === "office.opened")?.properties).toMatchObject({
    outcome: "ready",
    itemCount: 2,
  });
  const actions = summary.actions as string[];
  const via = (action: string) => (summary.actionVia as string[])[actions.indexOf(action)];
  expect(["type", "formula", "paste", "clear", "undo"].map(via)).toEqual([
    "keyboard",
    "keyboard",
    "keyboard",
    "keyboard",
    "toolbar",
  ]);
  // Digits, signs, Enter and Delete. What is pressed to move on or to undo writes nothing.
  expect(summary).toMatchObject({ typedKeys: 12, editProblems: 0, drawProblems: 0 });
  expect(JSON.stringify(events)).not.toContain("SECRET");
});
