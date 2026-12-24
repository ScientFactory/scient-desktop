export interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** Excel's 1904 system starts this many days later. */
const offset1904 = 1462;

export function monthLength(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Days from 30 December 1899, which makes 1 March 1900 day 61 as in Excel. */
function dayCount({ year, month, day }: CalendarDate): number {
  // Counting years from March puts the leap day last, so no month before it moves.
  const shifted = month > 2 ? year : year - 1;
  const leaps = Math.floor(shifted / 4) - Math.floor(shifted / 100) + Math.floor(shifted / 400);
  const inYear = Math.floor((153 * ((month + 9) % 12) + 2) / 5) + day - 1;
  return shifted * 365 + leaps + inYear - 693_899;
}

/**
 * The number Excel stores for a date, or undefined for a date it cannot hold.
 * Excel's 1900 system counts a 29 February 1900 that never was, so the days before it are one lower.
 */
export function dateSerial(date: CalendarDate, date1904: boolean): number | undefined {
  const { year, month, day } = date;
  if (year < 1900 || year > 9999 || month < 1 || month > 12) return undefined;
  if (day < 1 || day > monthLength(year, month)) return undefined;
  const days = dayCount(date);
  if (date1904) return days >= offset1904 ? days - offset1904 : undefined;
  return days < 61 ? days - 1 : days;
}

export function serialDate(serial: number, date1904: boolean): CalendarDate | undefined {
  const whole = Math.floor(serial);
  if (whole < (date1904 ? 0 : 1) || (!date1904 && whole === 60)) return undefined;
  const days = date1904 ? whole + offset1904 : whole < 60 ? whole + 1 : whole;
  let year = 1900 + Math.floor((days - 2) / 366);
  while (dayCount({ year: year + 1, month: 1, day: 1 }) <= days) year++;
  if (year > 9999) return undefined;
  let month = 1;
  while (month < 12 && dayCount({ year, month: month + 1, day: 1 }) <= days) month++;
  return { year, month, day: days - dayCount({ year, month, day: 1 }) + 1 };
}

/** Excel's documented window: 00–29 are 2000–2029, 30–99 are 1930–1999. */
export function fullYear(digits: string): number {
  const year = Number(digits);
  if (digits.length !== 2) return year;
  return year < 30 ? 2000 + year : 1900 + year;
}
