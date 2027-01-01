import {
  BrainCircuitIcon,
  FileTextIcon,
  FolderSyncIcon,
  Layers3Icon,
  Mic2Icon,
  PlugIcon,
} from "lucide-react";
import type { ComponentType } from "react";

import type { SettingsPath } from "../../components/settings/settingsSearch";
import { AccountsIcon } from "../accounts/AccountsIcon";

function ScientificComputingIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" focusable="false" viewBox="0 0 14 14">
      <path
        d="M10.5 4V3a.625.625 0 0 0-.625-.625H3.75a.3125.3125 0 0 0-.25.5l2.625 3.5a1.125 1.125 0 0 1 0 1.35l-2.625 3.5a.3125.3125 0 0 0 .25.5h6.125a.625.625 0 0 0 .625-.625V10"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.25"
      />
    </svg>
  );
}

/** Icons of the settings pages T3 does not have. The nav's own record keeps the full set checked. */
export const SCIENT_SETTINGS_SECTION_ICONS = {
  "/settings/custom-models": BrainCircuitIcon,
  "/settings/transcription": Mic2Icon,
  "/settings/skills": Layers3Icon,
  "/settings/extensions": PlugIcon,
  "/settings/accounts": AccountsIcon,
  "/settings/scientific-computing": ScientificComputingIcon,
  "/settings/documents": FileTextIcon,
  "/settings/synced-folders": FolderSyncIcon,
} satisfies Partial<Record<SettingsPath, ComponentType<{ className?: string }>>>;
