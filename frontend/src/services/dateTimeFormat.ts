/**
 * Formats a timestamp into Indian Standard Time (IST, Asia/Kolkata).
 * Format: "D MMM YYYY, hh:mm:ss am/pm IST".
 * 
 * Works consistently across all browsers regardless of operating system timezone.
 */
export function formatISTDateTime(dateInput: string | number | Date | null | undefined): string {
  if (!dateInput) return "Date unavailable";
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return "Invalid date";

  try {
    const formatted = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).format(date);

    return `${formatted} IST`;
  } catch {
    // Deterministic fallback if Intl fails
    const istOffsetMs = (5 * 60 + 30) * 60 * 1000;
    const istDate = new Date(date.getTime() + istOffsetMs);
    return `${istDate.toUTCString().replace("GMT", "IST")}`;
  }
}
