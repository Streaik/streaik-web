export const frequencies = ['Once', 'Hourly', 'Daily', 'Weekly'] as const;
export type Frequency = typeof frequencies[number];
export type Schedule = { frequency: Frequency; start: string; zone: string };

const hour = 3600000;
const day = 24 * hour;

export function encodeSchedule({ frequency, start, zone }: Schedule) {
  return `${frequency}|${start}|${zone}`;
}

export function defaultSchedule(): Schedule {
  const date = new Date(Date.now() + 5 * 60000);
  return { frequency: 'Once', zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    start: new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16) };
}

// Wall-clock arithmetic uses UTC as a neutral calendar. Resolve the offsets on
// either side of a transition: earlier instant for folds, forward by the gap for skips.
function calendar(zone: string) {
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const wall = (instant: number) => Date.parse(format.format(instant).replace(' ', 'T') + 'Z');
  function resolve(local: number) {
    const early = local - (wall(local - day) - (local - day));
    if (wall(early) === local) return early;
    const late = local - (wall(local + day) - (local + day));
    return wall(late) === local ? late : early;
  }
  return { wall, resolve };
}

// Return the latest unclaimed due occurrence, or the next future occurrence.
// No iteration over missed periods, even after a long absence.
export function occurrence(value: unknown, last?: number, now = Date.now()) {
  if (typeof value !== 'string') return;
  const [frequency, start, zone, extra] = value.split('|');
  if (extra !== undefined || !zone || !frequencies.includes(frequency as Frequency) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(start) || (last !== undefined && !Number.isSafeInteger(last))) return;
  const origin = Date.parse(start + ':00Z');
  if (!Number.isFinite(origin) || new Date(origin).toISOString().slice(0, 16) !== start) return;
  try {
    const { wall, resolve } = calendar(zone);
    const first = resolve(origin);
    let at = first;
    const cursor = Math.max(last ?? first, now);
    if (frequency === 'Hourly') {
      at += Math.floor((cursor - first) / hour) * hour;
      if (last !== undefined && at <= last) at += hour;
    } else if (frequency !== 'Once') {
      const step = frequency === 'Daily' ? day : 7 * day;
      let index = Math.max(0, Math.floor((wall(cursor) - origin) / step));
      at = resolve(origin + index * step);
      if (at > cursor && index > 0) at = resolve(origin + --index * step);
      const next = resolve(origin + (index + 1) * step);
      if (next <= cursor || (last !== undefined && at <= last)) at = next;
    }
    if (!Number.isFinite(at) || (last !== undefined && at <= last)) return;
    return { at, frequency: frequency as Frequency, zone, first };
  } catch { return; } // Invalid or unavailable time zone: never substitute the local zone.
}
