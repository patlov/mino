export interface SnoozePreset {
  id: string;
  label: string;
  sublabel: string;
  getTimestamp: (now?: Date) => number;
}

function atHour(base: Date, daysAhead: number, hour: number, minute = 0): Date {
  const d = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + daysAhead,
    hour,
    minute,
    0,
    0,
  );
  return d;
}

function formatShort(date: Date): string {
  return date.toLocaleString([], {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function getSnoozePresets(now = new Date()): SnoozePreset[] {
  // Later today: +3 hours (rounded to :00), or 6:00 PM if earlier than 3pm, else tomorrow morning
  const laterToday = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  laterToday.setMinutes(0, 0, 0);
  if (laterToday.getTime() <= now.getTime() + 30 * 60 * 1000) {
    laterToday.setHours(laterToday.getHours() + 1);
  }

  const tomorrow = atHour(now, 1, 9, 0);

  // Next Monday 9:00 AM
  const dayOfWeek = now.getDay(); // 0=Sun..6=Sat
  const daysUntilMonday = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  const nextWeek = atHour(now, daysUntilMonday, 9, 0);

  // Next weekend (Saturday 10:00 AM)
  const daysUntilSat = dayOfWeek === 6 ? 7 : (6 - dayOfWeek + 7) % 7 || 7;
  const thisWeekend = atHour(now, daysUntilSat, 10, 0);

  return [
    {
      id: 'later-today',
      label: 'Later today',
      sublabel: formatShort(laterToday),
      getTimestamp: () => laterToday.getTime(),
    },
    {
      id: 'tomorrow',
      label: 'Tomorrow morning',
      sublabel: formatShort(tomorrow),
      getTimestamp: () => tomorrow.getTime(),
    },
    {
      id: 'weekend',
      label: 'This weekend',
      sublabel: formatShort(thisWeekend),
      getTimestamp: () => thisWeekend.getTime(),
    },
    {
      id: 'next-week',
      label: 'Next week',
      sublabel: formatShort(nextWeek),
      getTimestamp: () => nextWeek.getTime(),
    },
  ];
}

export function formatSnoozeUntil(timestampMs: number): string {
  const target = new Date(timestampMs);
  const now = new Date();
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const isTomorrow =
    target.getFullYear() === tomorrow.getFullYear() &&
    target.getMonth() === tomorrow.getMonth() &&
    target.getDate() === tomorrow.getDate();

  const timeStr = target.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `Today, ${timeStr}`;
  if (isTomorrow) return `Tomorrow, ${timeStr}`;
  return (
    target.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) +
    `, ${timeStr}`
  );
}
