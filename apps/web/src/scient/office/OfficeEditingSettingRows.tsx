import { useGT } from "gt-react";

import { ScopedSwitch } from "~/components/settings/ScopedSwitch";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";

/** Settings → Labs: whether Office files can be edited in Scient. Their readers always stay. */
export function OfficeEditingSettingRows() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const rows = [
    {
      id: "word-editing",
      setting: "wordEditingEnabled",
      label: gt`Word editing`,
      description: gt`Edit project Word files (.docx) in the file panel, alone or with agents. While off, they open in the reader and agents cannot use Scient's Word editor.`,
    },
    {
      id: "powerpoint-editing",
      setting: "powerPointEditingEnabled",
      label: gt`PowerPoint editing`,
      description: gt`Edit project PowerPoint files (.pptx) in the file panel. While off, they open in the reader. Unsaved edits are kept until you turn it on again.`,
    },
    {
      id: "excel-editing",
      setting: "excelEditingEnabled",
      label: gt`Excel editing`,
      description: gt`Experimental, so work on a copy. Edit project Excel files (.xlsx) in the file panel. While off, they open in the reader. Unsaved edits are kept until you turn it on again.`,
    },
  ] as const;
  return rows.map(({ id, setting, label, description }) => (
    <SettingsRow
      key={id}
      serverScoped
      {...searchableSetting(id)}
      settingKeys={[setting]}
      description={description}
      control={
        <ScopedSwitch
          settingKeys={[setting]}
          checked={settings[setting]}
          onCheckedChange={(checked) => updateSettings({ [setting]: Boolean(checked) })}
          aria-label={label}
        />
      }
    />
  ));
}
