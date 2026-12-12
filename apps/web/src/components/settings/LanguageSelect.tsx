import { nativeLanguageName, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import { msg, useGT, useMessages } from "gt-react";
import type { ComponentProps, ReactNode } from "react";

import { SUPPORTED_LOCALES } from "../../i18n/locales";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const SYSTEM_LANGUAGE_LABEL = msg("System default");

/** Picks the saved `language` setting; a saved value no catalog matches shows as System default. */
export function LanguageSelect(props: {
  readonly language: string;
  readonly onLanguageChange: (language: string) => void;
  readonly variant?: ComponentProps<typeof SelectTrigger>["variant"];
  readonly width?: ComponentProps<typeof SelectTrigger>["width"];
  readonly icon?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const value = SUPPORTED_LOCALES.includes(props.language) ? props.language : SYSTEM_LANGUAGE;
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next) props.onLanguageChange(next);
      }}
    >
      <SelectTrigger
        aria-label={gt`Language`}
        size="sm"
        variant={props.variant}
        width={props.width}
      >
        {props.icon}
        <SelectValue>
          {value === SYSTEM_LANGUAGE ? m(SYSTEM_LANGUAGE_LABEL) : nativeLanguageName(value)}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        <SelectItem hideIndicator value={SYSTEM_LANGUAGE}>
          {m(SYSTEM_LANGUAGE_LABEL)}
        </SelectItem>
        {SUPPORTED_LOCALES.map((locale) => (
          <SelectItem hideIndicator key={locale} value={locale}>
            {nativeLanguageName(locale)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
