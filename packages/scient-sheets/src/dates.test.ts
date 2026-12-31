import { describe, expect, it } from "vite-plus/test";

import { dateSerial, monthLength, serialDate } from "./dates.ts";

describe("Excel's day numbers", () => {
  // The calendar itself is the reference: every day follows the one before it, and known days have known numbers.
  it.each([false, true])("goes through every day of 1900–2200 and back (1904: %s)", (date1904) => {
    let expected = date1904 ? 0 : 1;
    for (let year = date1904 ? 1904 : 1900; year <= 2200; year++)
      for (let month = 1; month <= 12; month++)
        for (let day = 1; day <= monthLength(year, month); day++) {
          if (!date1904 && expected === 60) expected++;
          const date = { year, month, day };
          if (dateSerial(date, date1904) !== expected)
            throw new Error(`${year}-${month}-${day} should be ${expected}`);
          const back = serialDate(expected, date1904);
          // An assertion for each of 110,000 days would take most of the time.
          if (back?.year !== year || back.month !== month || back.day !== day)
            expect(back).toEqual(date);
          expected++;
        }
  });

  it("known days", () => {
    expect(dateSerial({ year: 2008, month: 1, day: 1 }, false)).toBe(39448);
    expect(dateSerial({ year: 9999, month: 12, day: 31 }, false)).toBe(2958465);
    expect(serialDate(2958465, false)).toEqual({ year: 9999, month: 12, day: 31 });
    expect(serialDate(2958466, false)).toBeUndefined();
  });
});
