import "../../index.css";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { GettingStartedPreferencesStep } from "./ScientGettingStartedView";
import { useScientOnboardingStorage } from "./storage";
import { SCIENT_PERSONALIZATION_STORAGE_KEY, profileChoices, type ScientWorkKind } from "./model";

function ProfileQuestion() {
  const { profile, saveProfile, skipProfileQuestion } = useScientOnboardingStorage();
  const [fields, setFields] = useState(() => profileChoices(profile).fields);
  const [roles, setRoles] = useState(() => profileChoices(profile).roles);
  const [workKinds, setKinds] = useState<ReadonlyArray<ScientWorkKind>>(profile.workKinds);
  if (profile.askedAt !== undefined) return <p>Question finished</p>;
  return (
    <>
      <GettingStartedPreferencesStep
        workKinds={workKinds}
        otherSelected={false}
        otherWork=""
        fields={fields}
        roles={roles}
        onFieldsChange={setFields}
        onRolesChange={setRoles}
        onToggleWorkKind={(kind) =>
          setKinds((current) =>
            current.includes(kind) ? current.filter((k) => k !== kind) : [...current, kind],
          )
        }
        onOtherSelectedChange={() => {}}
        onOtherWorkChange={() => {}}
        onContinue={() => saveProfile({ workKinds, fields, roles, fieldOrTopic: "" })}
      />
      <button onClick={skipProfileQuestion}>Skip question</button>
    </>
  );
}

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

it("saves optional field and role for an older profile and keeps the question finished after remount", async () => {
  using _storage = profileStorage();
  {
    await using screen = await render(<ProfileQuestion />);
    await screen.getByRole("combobox", { name: "Your field" }).click();
    await page.getByRole("option", { name: "Medicine & health" }).click();
    await page.getByRole("option", { name: "Biology & life sciences" }).click();
    await expect
      .element(page.getByRole("option", { name: "Medicine & health" }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("combobox", { name: "Your role" }).click();
    await page.getByRole("option", { name: "Postdoc" }).click();
    await page.getByRole("option", { name: "Industry" }).click();
    await page.getByRole("option", { name: "Student", exact: true }).click();
    await page.getByRole("option", { name: "Industry" }).click();
    await userEvent.keyboard("{Escape}");
    for (const name of ["General work", "Clinical medicine", "Legal work"]) {
      await screen.getByRole("checkbox", { name }).click();
    }
    const directory = import.meta.env.VITE_SCIENT_ONBOARDING_SCREENSHOTS;
    if (directory) {
      await page.viewport(390, 780);
      await page.screenshot({ path: `${directory}/profile-mobile.png`, element: screen.container });
      await page.viewport(1024, 768);
      await page.screenshot({
        path: `${directory}/profile-selected.png`,
        element: screen.container,
      });
    }
    await screen.getByRole("button", { name: "Continue", exact: true }).click();
    await expect.element(screen.getByText("Question finished")).toBeVisible();
  }
  await using reloaded = await render(<ProfileQuestion />);
  await expect.element(reloaded.getByText("Question finished")).toBeVisible();
  expect(JSON.parse(localStorage.getItem(SCIENT_PERSONALIZATION_STORAGE_KEY)!)).toMatchObject({
    fields: ["medicine", "biology"],
    roles: ["postdoc", "student"],
    workKinds: ["scientific", "general", "clinical", "legal"],
  });
});
