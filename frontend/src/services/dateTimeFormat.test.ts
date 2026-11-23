import { describe, expect, it } from "vitest";
import { formatISTDateTime } from "./dateTimeFormat";

describe("Phase 2: IST Date & Time Formatting (Asia/Kolkata)", () => {
  it("formats timestamps explicitly in Indian Standard Time (Asia/Kolkata)", () => {
    // 06:30:00 UTC = 12:00:00 PM IST
    const utcDate = "2026-11-09T06:30:00.000Z";
    const formatted = formatISTDateTime(utcDate);

    // Matches localized "9 Nov 2026, 12:00:00 pm IST"
    expect(formatted).toContain("IST");
    expect(formatted).toContain("2026");
    expect(formatted).toContain("12:00:00");
    expect(formatted.toLowerCase()).toContain("pm");
  });

  it("converts UTC timestamps correctly adding +5:30 hours", () => {
    // 23:30:00 UTC = 05:00:00 AM IST on next day
    const date1 = "2026-11-08T23:30:00.000Z";
    const formatted1 = formatISTDateTime(date1);
    expect(formatted1).toContain("9 Nov");
    expect(formatted1).toContain("05:00:00");
    expect(formatted1.toLowerCase()).toContain("am");

    // 06:29:59 UTC = 11:59:59 AM IST
    const date2 = "2026-11-09T06:29:59.000Z";
    const formatted2 = formatISTDateTime(date2);
    expect(formatted2).toContain("9 Nov");
    expect(formatted2).toContain("11:59:59");
    expect(formatted2.toLowerCase()).toContain("am");
  });

  it("handles midnight transitions accurately", () => {
    // 18:29:59 UTC = 11:59:59 PM IST (date is still Nov 8)
    const beforeMidnight = "2026-11-08T18:29:59.000Z";
    const res1 = formatISTDateTime(beforeMidnight);
    expect(res1).toContain("8 Nov");
    expect(res1).toContain("11:59:59");
    expect(res1.toLowerCase()).toContain("pm");

    // 18:30:00 UTC = 12:00:00 AM IST (date transitions to Nov 9)
    const atMidnight = "2026-11-08T18:30:00.000Z";
    const res2 = formatISTDateTime(atMidnight);
    expect(res2).toContain("9 Nov");
    expect(res2).toContain("12:00:00");
    expect(res2.toLowerCase()).toContain("am");
  });

  it("safely handles missing, null, undefined, or empty timestamps", () => {
    expect(formatISTDateTime(null)).toBe("Date unavailable");
    expect(formatISTDateTime(undefined)).toBe("Date unavailable");
    expect(formatISTDateTime("")).toBe("Date unavailable");
  });

  it("safely handles invalid date strings or NaN Dates", () => {
    expect(formatISTDateTime("not-a-valid-date")).toBe("Invalid date");
    expect(formatISTDateTime(new Date(NaN))).toBe("Invalid date");
  });
});
