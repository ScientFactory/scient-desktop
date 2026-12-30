import type { Found, ReadingChoice, ReadingContext } from "./choices.ts";
import { type CalendarDate, dateSerial, fullYear } from "./dates.ts";
import { custom, formatKind, general, type NumberFormat } from "./formats.ts";
import { monthKey } from "./region.ts";

const clock = "(\\d{1,2}):(\\d{2})(?::(\\d{2})(\\.\\d{1,3})?)?(?:\\s*([ap])\\.?m\\.?)?";
const isoDate = new RegExp(`^(\\d{4})([-/.])(\\d{1,2})\\2(\\d{1,2})(?:[T\\s]+(${clock}))?$`, "i");
const numericDate = new RegExp(
  `^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4}|\\d{2})(?:,?\\s+(${clock}))?$`,
  "i",
);
const dayMonth = new RegExp(
  `^(\\d{1,2})[\\s\\-./]*(\\p{L}[\\p{L}\\p{M}\\u05f3']*\\.?)[\\s\\-./,]*(\\d{4}|\\d{2})(?:,?\\s+(${clock}))?$`,
  "iu",
);
const monthDay = new RegExp(
  `^(\\p{L}[\\p{L}\\p{M}\\u05f3']*\\.?)[\\s\\-./]*(\\d{1,2}),?[\\s\\-./]+(\\d{4})(?:,?\\s+(${clock}))?$`,
  "iu",
);
const shortMonths = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const wordDate = custom("d mmm yyyy");
const isoFormat = custom("yyyy-mm-dd");

export function readDate(typed: string, context: ReadingContext): Found | undefined {
  const iso = isoDate.exec(typed);
  if (iso) {
    const [, year, separator, month, day, time] = iso;
    const written = dateChoice(
      { year: Number(year), month: Number(month), day: Number(day) },
      time,
      context,
      separator === "-" ? isoFormat : wordDate,
    );
    if (!written) return { stay: true, choices: [] };
    // 2026-3-4 is a date in Excel, and also how some samples are numbered.
    return {
      choices: [written],
      ...(month?.length === 2 && day?.length === 2 ? {} : { doubt: true }),
    };
  }

  const numeric = numericDate.exec(typed);
  if (numeric) {
    const [, a = "", separator, b = "", years = "", time] = numeric;
    const year = fullYear(years);
    const { dmy, mdy } = bothOrders(year, a, b, time, context);
    const both = [dmy, mdy].filter((one) => one !== undefined);
    if (both.length === 0) return { stay: true, choices: [] };
    const dotted = separator === ".";
    // Codes such as 2-5-26 and versions such as 1.2.26 look the same as short dates.
    if (years.length === 2 && separator !== "/" && !(dotted && context.region.dottedDates))
      return { stay: true, choices: context.region.dateOrder === "mdy" ? both.reverse() : both };
    if (!dmy || !mdy || a === b) return { choices: both.slice(0, 1) };
    if (dotted) return { choices: [dmy] };
    if (context.dateOrder === "mixed") return { stay: true, choices: both };
    const order = context.dateOrder ?? context.region.dateOrder;
    // Regions that start with the year have no custom for 4/3/2026; Excel there reads the month first.
    const choices = order === "dmy" ? [dmy, mdy] : [mdy, dmy];
    return { doubt: true, choices };
  }

  const named = dayMonth.exec(typed);
  const american = named ? null : monthDay.exec(typed);
  if (named || american) {
    const [day, name, years, time] = named
      ? [named[1], named[2], named[3], named[4]]
      : [american?.[2], american?.[1], american?.[3], american?.[4]];
    const month = context.region.months.get(monthKey(name ?? ""));
    if (month === undefined) return undefined;
    const date = { year: fullYear(years ?? ""), month, day: Number(day) };
    const read = dateChoice(date, time, context, wordDate);
    if (!read) return { stay: true, choices: [] };
    // 4-Mar-26 is how Excel itself writes a date; 4MAR26 is how a batch is numbered.
    const run = named && years?.length === 2 && !/^\d+[\s\-./]+[^\d]*[\s\-./,]+\d/.test(typed);
    return { choices: [read], ...(run ? { stay: true } : {}) };
  }

  const short = shortDates(typed, context);
  return short.length ? { stay: true, choices: short } : undefined;
}

function dateChoice(
  date: CalendarDate,
  time: string | undefined,
  context: ReadingContext,
  fallback: NumberFormat,
): ReadingChoice | undefined {
  const day = dateSerial(date, context.date1904 ?? false);
  const at = time === undefined ? undefined : parseTime(time);
  if (day === undefined || (time !== undefined && (!at || at.fraction >= 1))) return undefined;
  const wanted = at ? "datetime" : "date";
  const existing = [context.format, context.dateFormat].find(
    (format) => format !== undefined && formatKind(format) === wanted,
  );
  const base = fallback.kind === "custom" ? fallback.pattern : "";
  const format = existing ?? (at ? custom(`${base} h:mm${at.seconds ? ":ss" : ""}`) : fallback);
  return {
    as: "date",
    value: { kind: "number", value: day + (at?.fraction ?? 0) },
    ...(existing !== undefined && existing === context.format ? {} : { format }),
    label: `${date.day} ${shortMonths[date.month - 1]} ${date.year}${at ? ` ${at.label}` : ""}`,
  };
}

/** The same two numbers as day and month, and as month and day. */
function bothOrders(
  year: number,
  a: string,
  b: string,
  time: string | undefined,
  context: ReadingContext,
): { readonly dmy: ReadingChoice | undefined; readonly mdy: ReadingChoice | undefined } {
  const read = (way: "dmy" | "mdy", month: string, day: string) => {
    const date = { year, month: Number(month), day: Number(day) };
    const choice = dateChoice(date, time, context, wordDate);
    return choice && { ...choice, way };
  };
  return { dmy: read("dmy", b, a), mdy: read("mdy", a, b) };
}

/** 1/2, 2-5 and SEPT2 stay text. When the year is known, the dates Excel would make are offered. */
function shortDates(typed: string, context: ReadingContext): readonly ReadingChoice[] {
  const { year, region } = context;
  const pair = /^(\d{1,2})[/-](\d{1,2})$/.exec(typed);
  const named =
    /^(\p{L}{3,}\.?)[\s-]?(\d{1,2})$/u.exec(typed) ??
    /^(\d{1,2})[\s-]?(\p{L}{3,}\.?)$/u.exec(typed);
  if (year === undefined || (!pair && !named)) return [];
  if (pair) {
    const [, a = "", b = ""] = pair;
    const { dmy, mdy } = bothOrders(year, a, b, undefined, context);
    const both = a === b ? [dmy] : region.dateOrder === "dmy" ? [dmy, mdy] : [mdy, dmy];
    return both.filter((one) => one !== undefined);
  }
  const name = /^\d/.test(named?.[1] ?? "") ? named?.[2] : named?.[1];
  const day = name === named?.[1] ? named?.[2] : named?.[1];
  const month = region.months.get(monthKey(name ?? ""));
  if (month === undefined) return [];
  const one = dateChoice({ year, month, day: Number(day) }, undefined, context, wordDate);
  return one ? [one] : [];
}

interface ClockTime {
  readonly fraction: number;
  readonly seconds: boolean;
  readonly half: boolean;
  readonly label: string;
}

function parseTime(typed: string): ClockTime | undefined {
  const match =
    new RegExp(`^${clock}$`, "i").exec(typed) ?? /^(\d+):(\d{2}):(\d{2})(\.\d{1,3})?$/.exec(typed);
  if (!match) return undefined;
  const [, hours, minutes, seconds, thousandths, half] = match;
  let hour = Number(hours);
  if (Number(minutes) > 59 || Number(seconds ?? 0) > 59) return undefined;
  if (half) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  }
  const total =
    hour * 3600 + Number(minutes) * 60 + Number(seconds ?? 0) + Number(thousandths ?? 0);
  return {
    fraction: total / 86_400,
    seconds: seconds !== undefined,
    half: half !== undefined,
    label: typed,
  };
}

export function readTime(typed: string, context: ReadingContext): Found | undefined {
  const time = parseTime(typed);
  if (!time) return undefined;
  const kind = formatKind(context.format ?? general);
  const keep = kind === "time" || kind === "duration";
  const choice: ReadingChoice = {
    as: "time",
    value: { kind: "number", value: time.fraction },
    ...(keep
      ? {}
      : {
          format: custom(
            time.fraction >= 1
              ? `[h]:mm${time.seconds ? ":ss" : ""}`
              : `h:mm${time.seconds ? ":ss" : ""}${time.half ? " AM/PM" : ""}`,
          ),
        }),
    label: typed,
  };
  // 1:10 is a dilution as often as a time, unless the column already holds times.
  if (!time.seconds && !time.half && !keep && !context.times)
    return { stay: true, choices: [choice] };
  return { choices: [choice] };
}
