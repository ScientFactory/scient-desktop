// SCIENT-OWNED: the link previews row in Settings → Browser.
import { useGT } from "gt-react";

import { SettingsRow } from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { Switch } from "../../components/ui/switch";
import { useUpdateScopedSettings } from "../../components/settings/useScopedSettings";
import { useClientSettings } from "../../hooks/useSettings";

export function LinkPreviewsSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.linkPreviewsEnabled);
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("link-previews")}
      description={gt`Show a page's title and details when you hover over its link in a chat. Scient asks the site, or a public service such as Crossref, for them.`}
      control={
        <Switch
          checked={enabled}
          aria-label={gt`Link previews`}
          onCheckedChange={(checked) => updateSettings({ linkPreviewsEnabled: Boolean(checked) })}
        />
      }
    />
  );
}
