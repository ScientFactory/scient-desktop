import "../../index.css";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { WorkProfileSettingsItem } from "./WorkProfileSettingsItem";
import { SCIENT_PERSONALIZATION_STORAGE_KEY } from "./model";

function profileStorage() {
  const previous = localStorage.getItem(SCIENT_PERSONALIZATION_STORAGE_KEY);
  localStorage.setItem(
    SCIENT_PERSONALIZATION_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 1,
      workKinds: ["scientific"],
      fieldOrTopic: "",
      updatedAt: "2026-10-01T00:00:00Z",
    }),
  );
  return {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(SCIENT_PERSONALIZATION_STORAGE_KEY);
      else localStorage.setItem(SCIENT_PERSONALIZATION_STORAGE_KEY, previous);
    },
  };
}

it("edits an older profile only in Settings, saves selections and discards cancelled edits", async () => {
  using _storage = profileStorage();
  {
    await using screen = await render(<WorkProfileSettingsItem />);
    expect(page.getByRole("dialog").query()).toBeNull();
    await screen.getByRole("button", { name: /^Your work/ }).click();
    await page.getByRole("combobox", { name: "Your field" }).click();
    await page.getByRole("option", { name: "Medicine & health" }).click();
    await page.getByRole("option", { name: "Biology & life sciences" }).click();
    await expect
      .element(page.getByRole("option", { name: "Medicine & health" }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Escape}");
    await page.getByRole("combobox", { name: "Your role" }).click();
    await page.getByRole("option", { name: "Postdoc" }).click();
    await page.getByRole("option", { name: "Industry" }).click();
    await page.getByRole("option", { name: "Student", exact: true }).click();
    await page.getByRole("option", { name: "Industry" }).click();
    await userEvent.keyboard("{Escape}");
    for (const name of ["General work", "Clinical medicine", "Legal work"]) {
      await page.getByRole("checkbox", { name }).click();
    }
    await page.getByRole("checkbox", { name: "Other" }).click();
    await page.getByRole("textbox", { name: "Describe how you use Scient" }).fill("Writing");
    await page.getByRole("button", { name: "Save" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  }
  await using reloaded = await render(<WorkProfileSettingsItem />);
  await reloaded.getByRole("button", { name: /^Your work/ }).click();
  const general = page.getByRole("checkbox", { name: "General work" });
  await expect.element(general).toBeChecked();
  await expect
    .element(page.getByRole("textbox", { name: "Describe how you use Scient" }))
    .toHaveValue("Writing");
  await general.click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await reloaded.getByRole("button", { name: /^Your work/ }).click();
  await expect.element(general).toBeChecked();
  expect(JSON.parse(localStorage.getItem(SCIENT_PERSONALIZATION_STORAGE_KEY)!)).toMatchObject({
    fieldOrTopic: "Writing",
    fields: ["medicine", "biology"],
    roles: ["postdoc", "student"],
    workKinds: ["scientific", "general", "clinical", "legal"],
  });
});
