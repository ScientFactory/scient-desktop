import { useAtomValue } from "@effect/atom-react";
import { SettingsIcon } from "lucide-react";
import { hasMcpFailuresAtom } from "../../state/presentation";

export function SidebarSettingsIcon() {
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  return (
    <>
      <SettingsIcon />
      {hasMcpFailures ? (
        <span
          aria-hidden
          className="absolute end-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
        />
      ) : null}
    </>
  );
}
