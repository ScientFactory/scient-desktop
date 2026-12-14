// SCIENT-OWNED: one installation preference for this computer, shared by all windows.
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";

export function AutomaticUpdatesSetting() {
  const gt = useGT();
  const setting = useSearchableSetting()("automatic-updates");
  const bridge = window.desktopBridge;
  const read = bridge?.getAutomaticUpdates;
  const save = bridge?.setAutomaticUpdates;
  const [enabled, setEnabled] = useState(() => read?.() ?? false);
  const [pending, setPending] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- another desktop window can change the machine's preference
  useEffect(() => {
    if (!read) return;
    const refresh = () => setEnabled(read());
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [read]);

  if (!read || !save) return null;
  return (
    <SettingsRow
      {...setting}
      description={gt`Scient installs downloaded updates when you quit or restarts after 30 minutes of inactivity, once your work is saved. On macOS, an update that has already been prepared installs the next time you quit, even if you turn this off.`}
      control={
        <Switch
          aria-label={setting.title}
          checked={enabled}
          disabled={pending}
          onCheckedChange={(next) => {
            setPending(true);
            void save(Boolean(next))
              .catch(() => {
                toastManager.add({ type: "error", title: gt`Couldn’t save the update setting.` });
              })
              .finally(() => {
                setEnabled(read());
                setPending(false);
              });
          }}
        />
      }
    />
  );
}
