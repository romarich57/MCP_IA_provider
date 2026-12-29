const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MAX_WAIT_MS = 32 * 86_400_000;
/** Marge : le quota n'est pas toujours rendu à la seconde annoncée. */
const MARGIN_MS = 60_000;

const RELATIVE =
  /(?:try again|resets?|retry) in ((?:\d+(?:\.\d+)?\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[dhms])\b[\s,]*(?:and\s+)?)+)/i;
const ABSOLUTE =
  /(?:try again at|resets?(?: at)?)\s+(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;

/**
 * Lit l'heure de reprise annoncée par un moteur, dans le fuseau de la machine, comme l'affichent les CLIs.
 * Renvoie undefined au moindre doute : l'attente fixe des réglages s'applique alors.
 */
export function parseResetTime(message: string, now: number): number | undefined {
  const at = readRelative(message, now) ?? readAbsolute(message, now);
  return at !== undefined && at > now && at - now <= MAX_WAIT_MS ? at + MARGIN_MS : undefined;
}

function readRelative(message: string, now: number): number | undefined {
  const duration = RELATIVE.exec(message)?.[1];
  if (!duration) return undefined;
  let total = 0;
  for (const [, amount = '0', unit = 's'] of duration.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) {
    total += Number(amount) * (UNIT_MS[unit.toLowerCase()] ?? 0);
  }
  return now + total;
}

function readAbsolute(message: string, now: number): number | undefined {
  const match = ABSOLUTE.exec(message);
  if (!match) return undefined;
  const [, month, day, year, hours, minutes, half] = match;
  // « resets 5 » seul est ambigu : il faut des minutes ou am/pm.
  if (minutes === undefined && half === undefined) return undefined;
  let hour = Number(hours);
  if (half ? hour < 1 || hour > 12 : hour > 23) return undefined;
  if (half) hour = (hour % 12) + (half.toLowerCase() === 'pm' ? 12 : 0);
  const date = new Date(now);
  if (month) {
    const index = MONTHS.indexOf(month.toLowerCase());
    if (index < 0) return undefined;
    date.setFullYear(year ? Number(year) : date.getFullYear(), index, Number(day));
  }
  date.setHours(hour, Number(minutes ?? 0), 0, 0);
  if (date.getTime() <= now) {
    if (!month) date.setDate(date.getDate() + 1);
    else if (!year) date.setFullYear(date.getFullYear() + 1);
  }
  return date.getTime();
}
