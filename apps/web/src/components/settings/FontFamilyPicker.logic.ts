import { foldSearchText } from "@t3tools/shared/path";
import { cssFontFamilyName } from "../../appearanceFonts";

export const DEFAULT_FONT_VALUE = "__default__";

export function getFontPickerPreviewFontFamily(
  item: string,
  defaultPreviewFontFamily: string,
): string {
  if (item === DEFAULT_FONT_VALUE) return defaultPreviewFontFamily;
  const exactFamily = cssFontFamilyName(item);
  return exactFamily === null
    ? defaultPreviewFontFamily
    : `${exactFamily}, ${defaultPreviewFontFamily}`;
}

export function getFontPickerItems(input: {
  readonly families: readonly string[];
  readonly query: string;
  readonly defaultFamily: string;
  readonly defaultOptionLabel: string;
}): string[] {
  const needle = foldSearchText(input.query.trim());
  const matches = (text: string) => needle.length === 0 || foldSearchText(text).includes(needle);
  const items: string[] = [];
  if (matches(`${input.defaultOptionLabel} ${input.defaultFamily}`)) items.push(DEFAULT_FONT_VALUE);
  items.push(...input.families.filter(matches));
  return items;
}

export function getFontPickerDisplayLabel(
  selectedFamily: string,
  defaultOptionLabel: string,
): string {
  return selectedFamily.length === 0 ? defaultOptionLabel : selectedFamily;
}

export function getFontFamilyPreference(value: string): string {
  return value === DEFAULT_FONT_VALUE ? "" : value;
}
