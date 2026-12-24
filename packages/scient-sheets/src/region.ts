export type DateOrder = "dmy" | "mdy" | "ymd";
export type Decimal = "." | ",";

/** How a person's computer writes numbers and dates. */
export interface Region {
  readonly locale: string;
  readonly dateOrder: DateOrder;
  /** Regions that write 4.3.2026. There a dotted date may have a two-digit year. */
  readonly dottedDates: boolean;
  readonly decimal: Decimal;
  /** The characters that may separate thousands. */
  readonly groups: readonly string[];
  /** Size of the groups left of the last three digits: 2 in India, 3 elsewhere. */
  readonly groupSize: 2 | 3;
  /** Month names, lower case and without a final point, to 1–12. English is always understood. */
  readonly months: ReadonlyMap<string, number>;
}

const spaces = [" ", "\u00a0", "\u202f", "\u2009"];
const apostrophes = ["'", "\u2019"];

export function monthKey(name: string): string {
  return name.normalize("NFC").toLowerCase().replace(/\.$/, "");
}

export function regionFromLocale(locale: string): Region {
  const tag = supported(locale);
  const options = { calendar: "gregory", numberingSystem: "latn", timeZone: "UTC" } as const;
  const parts = new Intl.DateTimeFormat(tag, {
    ...options,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(Date.UTC(2026, 11, 25));
  const order = parts
    .flatMap((part) =>
      part.type === "year" || part.type === "month" || part.type === "day" ? [part.type[0]] : [],
    )
    .join("");
  const numbers = (value: number) =>
    new Intl.NumberFormat(tag, { numberingSystem: "latn" }).formatToParts(value);
  const decimal = numbers(1.5).find((part) => part.type === "decimal")?.value;
  const large = numbers(123456789);
  const group = large.find((part) => part.type === "group")?.value;

  return {
    locale: tag,
    dateOrder: order === "mdy" || order === "ymd" ? order : "dmy",
    dottedDates: parts.some((part) => part.type === "literal" && part.value.trim() === "."),
    decimal: decimal === "," ? "," : ".",
    groups:
      group === undefined
        ? []
        : spaces.includes(group)
          ? spaces
          : apostrophes.includes(group)
            ? apostrophes
            : [group],
    groupSize: large.filter((part) => part.type === "integer")[1]?.value.length === 2 ? 2 : 3,
    months: monthNames(tag, options),
  };
}

function supported(locale: string): string {
  try {
    return Intl.DateTimeFormat.supportedLocalesOf(locale)[0] ?? "en-US";
  } catch {
    return "en-US";
  }
}

function monthNames(tag: string, options: Intl.DateTimeFormatOptions): Map<string, number> {
  const names = new Map<string, number>([["sept", 9]]);
  for (const locale of ["en-US", tag])
    for (const month of ["long", "short"] as const)
      for (const day of [undefined, "numeric"] as const) {
        const format = new Intl.DateTimeFormat(locale, {
          ...options,
          month,
          ...(day ? { day } : {}),
        });
        for (let index = 0; index < 12; index++) {
          const name = format
            .formatToParts(Date.UTC(2026, index, 15))
            .find((part) => part.type === "month")?.value;
          // A region that writes its months as numbers has no names to add.
          if (!name || /\d/.test(name)) continue;
          names.set(monthKey(name), index + 1);
          // Hebrew writes "4 במרץ 2026"; Intl may leave the ב in the literal before the name.
          if (/^[\u05d0-\u05ea]/.test(name)) names.set(`ב${monthKey(name)}`, index + 1);
        }
      }
  return names;
}
