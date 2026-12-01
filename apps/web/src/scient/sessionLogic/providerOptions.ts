import { compareProviderDriverKinds, ProviderDriverKind } from "@t3tools/contracts";

export type ProviderPickerKind = ProviderDriverKind;

const PROVIDER_OPTIONS_UNORDERED: Array<{
  value: ProviderPickerKind;
  label: string;
  available: boolean;
  /** Shown on the model picker sidebar when relevant */
  pickerSidebarBadge?: "new" | "soon";
}> = [
  { value: ProviderDriverKind.make("codex"), label: "Codex", available: true },
  { value: ProviderDriverKind.make("claudeAgent"), label: "Claude", available: true },
  { value: ProviderDriverKind.make("pi"), label: "Pi", available: true, pickerSidebarBadge: "new" },
  {
    value: ProviderDriverKind.make("omp"),
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider name
    label: "Oh My Pi",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("scient"),
    label: "Scient",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("opencode"),
    label: "OpenCode",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("cursor"),
    label: "Grok Build",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("grok"),
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider name
    label: "Grok CLI (legacy)",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("droid"),
    // oxlint-disable-next-line t3code/no-untranslated-copy -- provider name
    label: "Droid",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("antigravity"),
    label: "Antigravity",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("muse"),
    label: "Muse Code",
    available: true,
    pickerSidebarBadge: "new",
  },
];

export const PROVIDER_OPTIONS = PROVIDER_OPTIONS_UNORDERED.toSorted((left, right) =>
  compareProviderDriverKinds(left.value, right.value),
);
