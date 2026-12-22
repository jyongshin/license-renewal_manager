const millisecondsPerHour = 60 * 60 * 1_000;
const millisecondsPerDay = 24 * millisecondsPerHour;
const kstOffset = 9 * millisecondsPerHour;

// P02, P03, P09: offsets are calendar days before the final expiry.
const noticeOffsets = {
  "D-30 안내": 30,
  "D-15 리마인드": 15,
  "D-10 알림": 10,
} as const;

export type NoticeType = keyof typeof noticeOffsets;

function calendarDay(date: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000")) {
    throw new RangeError(`Invalid calendar date: ${date}`);
  }
  const day = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
    throw new RangeError(`Invalid calendar date: ${date}`);
  }
  return day;
}

function formatCalendarDay(day: Date): string {
  const year = day.getUTCFullYear();
  if (!Number.isFinite(year) || year < 1 || year > 9999) {
    throw new RangeError("Calendar date is out of range.");
  }
  return day.toISOString().slice(0, 10);
}

export function getKstDate(instant: Date): string {
  return formatCalendarDay(new Date(instant.getTime() + kstOffset));
}

export function getKstTimestamp(instant: Date): string {
  const localTime = new Date(instant.getTime() + kstOffset);
  return `${formatCalendarDay(localTime)} ${localTime.toISOString().slice(11, 19)}`;
}

export function getNoticeTime(scheduledDate: string): number {
  return calendarDay(scheduledDate).getTime() + 10 * millisecondsPerHour - kstOffset;
}

// P03: leap-day starts roll forward to March 1 when the target year has no February 29.
export function calculateEndDate(startDate: string, renewalYears: number): string {
  if (!Number.isSafeInteger(renewalYears) || renewalYears < 1) {
    throw new RangeError("Renewal years must be a positive integer.");
  }
  const day = calendarDay(startDate);
  day.setUTCFullYear(day.getUTCFullYear() + renewalYears);
  return formatCalendarDay(day);
}

function subtractCalendarDays(date: string, days: number): string {
  return formatCalendarDay(new Date(calendarDay(date).getTime() - days * millisecondsPerDay));
}

// P08: weekends and locally registered holidays move to the previous business day.
function businessDayOnOrBefore(date: string, holidays: ReadonlySet<string>): string {
  let candidate = date;
  while (true) {
    const weekday = calendarDay(candidate).getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !holidays.has(candidate)) {
      return candidate;
    }
    candidate = subtractCalendarDays(candidate, 1);
  }
}

export function calculateNoticeDates(
  endDate: string,
  holidays: ReadonlySet<string>,
): Record<NoticeType, string> {
  return {
    "D-30 안내": businessDayOnOrBefore(subtractCalendarDays(endDate, noticeOffsets["D-30 안내"]), holidays),
    "D-15 리마인드": businessDayOnOrBefore(subtractCalendarDays(endDate, noticeOffsets["D-15 리마인드"]), holidays),
    "D-10 알림": businessDayOnOrBefore(subtractCalendarDays(endDate, noticeOffsets["D-10 알림"]), holidays),
  };
}

// P10: count back from the adjusted D-15 date, even if it has already moved.
export function calculateReminderAlertDate(
  reminderDate: string,
  holidays: ReadonlySet<string>,
): string {
  return businessDayOnOrBefore(subtractCalendarDays(reminderDate, 1), holidays);
}

export function compareNoticeStages(left: NoticeType, right: NoticeType): number {
  return noticeOffsets[right] - noticeOffsets[left];
}
